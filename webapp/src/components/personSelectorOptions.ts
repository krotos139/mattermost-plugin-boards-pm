// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Pure helpers behind the person picker (PersonSelector). They decide
// which users are suggested and in what order, so the most likely picks
// are at the top of the dropdown:
//
//   1. users already set in person-type properties on this board's cards,
//      most frequent first;
//   2. the remaining board members, by display name;
//   3. everyone else the team search returned, by display name.
//
// Kept free of React/redux so the ordering can be unit tested.

import {IPropertyTemplate, PropertyTypeEnum} from '../blocks/board'
import {Card} from '../blocks/card'
import {IUser} from '../user'

export const PERSON_PROPERTY_TYPES: readonly PropertyTypeEnum[] = ['person', 'multiPerson', 'personNotify', 'multiPersonNotify']

export const isPersonPropertyType = (type: PropertyTypeEnum | undefined): boolean => {
    return Boolean(type) && PERSON_PROPERTY_TYPES.includes(type as PropertyTypeEnum)
}

// userId -> number of card property values that reference the user.
export type PersonUsageCounts = Record<string, number>

// Counts how often each user appears as a value of a person-type property
// (person, multiPerson, personNotify, multiPersonNotify) on the given cards.
// A user listed twice in the same multi-person value counts once.
export const countPersonUsage = (cardProperties: IPropertyTemplate[] | undefined, cards: Card[]): PersonUsageCounts => {
    const counts: PersonUsageCounts = {}
    const personPropertyIds = (cardProperties || []).
        filter((template) => isPersonPropertyType(template.type)).
        map((template) => template.id)
    if (personPropertyIds.length === 0) {
        return counts
    }

    for (const card of cards) {
        const properties = card.fields?.properties
        if (!properties) {
            continue
        }
        for (const propertyId of personPropertyIds) {
            const value = properties[propertyId]
            if (!value) {
                continue
            }
            const ids = Array.isArray(value) ? new Set(value) : [value]
            ids.forEach((id) => {
                if (typeof id === 'string' && id !== '') {
                    counts[id] = (counts[id] || 0) + 1
                }
            })
        }
    }
    return counts
}

const lower = (value: string | undefined | null): string => (value || '').toLowerCase()

// Case-insensitive substring match on username, first name, last name,
// full name and nickname. An empty (or blank) query matches everyone.
export const userMatchesQuery = (user: IUser, query: string): boolean => {
    const q = query.trim().toLowerCase()
    if (!q) {
        return true
    }
    const fullName = `${user.firstname || ''} ${user.lastname || ''}`.trim()
    return lower(user.username).includes(q) ||
        lower(user.firstname).includes(q) ||
        lower(user.lastname).includes(q) ||
        lower(fullName).includes(q) ||
        lower(user.nickname).includes(q)
}

export const isInactiveUser = (user: IUser): boolean => Boolean(user.delete_at && user.delete_at > 0)

export type PersonOptionGroup = {
    label: string
    options: IUser[]
}

export type PersonOptions = Array<IUser | PersonOptionGroup>

export type PersonOptionLabels = {
    me: string
    usedOnBoard: string
    boardMembers: string
    others: string
}

export type BuildPersonOptionsArgs = {
    query: string

    // How often each user is used on the board's cards (see countPersonUsage).
    usageCounts: PersonUsageCounts

    // Resolves a used user id to a user object. Return undefined for ids
    // that are unknown or that must not be offered (e.g. non-members when
    // only board members can be picked).
    lookupUser: (userId: string) => IUser | undefined

    boardUsers: IUser[]

    // Team search results for `query`. Undefined when only board members
    // can be picked: no "others" group is produced then.
    searchResults?: IUser[]

    me?: IUser | null
    showMe?: boolean

    // Keep deactivated users in the suggestions (filters may need them).
    includeInactive?: boolean

    labels: PersonOptionLabels
    getDisplayName: (user: IUser) => string
}

// The pseudo-user shown as "Me" at the top of the list when showMe is set.
export const makeMeOption = (me: IUser, label: string): IUser => ({
    id: me.id,
    username: label,
    email: '',
    nickname: '',
    firstname: '',
    lastname: '',
    props: {},
    create_at: me.create_at,
    update_at: me.update_at,
    is_bot: false,
    is_guest: me.is_guest,
    roles: me.roles,
})

export const buildPersonOptions = (args: BuildPersonOptionsArgs): PersonOptions => {
    const {query, usageCounts, lookupUser, boardUsers, searchResults, me, showMe, includeInactive, labels, getDisplayName} = args

    const displayNames = new Map<string, string>()
    const nameOf = (user: IUser): string => {
        let name = displayNames.get(user.id)
        if (name === undefined) {
            name = getDisplayName(user) || user.username || ''
            displayNames.set(user.id, name)
        }
        return name
    }
    const byDisplayName = (a: IUser, b: IUser): number => {
        return nameOf(a).localeCompare(nameOf(b), undefined, {sensitivity: 'base'}) || a.id.localeCompare(b.id)
    }

    const listed = new Set<string>()
    const result: PersonOptions = []

    // The server search also matches fields the client may not see (e.g.
    // full names hidden by the privacy settings), so a search hit always
    // counts as a match, and it is shown in the group it belongs to.
    const searchHitIds = new Set((searchResults || []).map((u) => u.id))
    const isCandidate = (user: IUser | undefined): user is IUser => {
        if (!user || !user.id || listed.has(user.id)) {
            return false
        }
        if (!includeInactive && isInactiveUser(user)) {
            return false
        }
        return searchHitIds.has(user.id) || userMatchesQuery(user, query)
    }

    if (showMe && me) {
        listed.add(me.id)
        const q = query.trim().toLowerCase()
        if (!q || labels.me.toLowerCase().includes(q) || userMatchesQuery(me, q)) {
            result.push(makeMeOption(me, labels.me))
        }
    }

    // 1. Users already used on this board, most frequent first.
    const used = Object.keys(usageCounts).
        map((id) => lookupUser(id)).
        filter(isCandidate).
        sort((a, b) => ((usageCounts[b.id] || 0) - (usageCounts[a.id] || 0)) || byDisplayName(a, b))
    used.forEach((u) => listed.add(u.id))
    if (used.length > 0) {
        result.push({label: labels.usedOnBoard, options: used})
    }

    // 2. The rest of the board members.
    const members: IUser[] = []
    for (const user of boardUsers) {
        if (isCandidate(user)) {
            members.push(user)
            listed.add(user.id)
        }
    }
    members.sort(byDisplayName)
    if (members.length > 0) {
        result.push({label: labels.boardMembers, options: members})
    }

    // 3. Everyone else the team search found.
    if (searchResults) {
        const others: IUser[] = []
        for (const user of searchResults) {
            if (isCandidate(user)) {
                others.push(user)
                listed.add(user.id)
            }
        }
        others.sort(byDisplayName)
        if (others.length > 0) {
            result.push({label: labels.others, options: others})
        }
    }

    return result
}
