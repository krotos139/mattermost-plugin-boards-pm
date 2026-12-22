// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {IPropertyTemplate} from '../blocks/board'
import {Card, createCard} from '../blocks/card'
import {IUser} from '../user'

import {
    buildPersonOptions,
    BuildPersonOptionsArgs,
    countPersonUsage,
    PersonOptionGroup,
    PersonOptions,
    userMatchesQuery,
} from './personSelectorOptions'

const makeUser = (id: string, username: string, extra: Partial<IUser> = {}): IUser => ({
    id,
    username,
    email: '',
    nickname: '',
    firstname: '',
    lastname: '',
    props: {},
    create_at: 0,
    update_at: 0,
    delete_at: 0,
    is_bot: false,
    is_guest: false,
    roles: 'system_user',
    ...extra,
})

const template = (id: string, type: IPropertyTemplate['type']): IPropertyTemplate => ({id, name: id, type, options: []})

const makeCard = (properties: Record<string, string | string[]>): Card => {
    const card = createCard()
    card.boardId = 'board-1'
    card.fields.properties = properties
    return card
}

const labels = {me: 'Me', usedOnBoard: 'Used on this board', boardMembers: 'Board members', others: 'Not board members'}

const build = (args: Partial<BuildPersonOptionsArgs> & {users?: IUser[]}): PersonOptions => {
    const byId: Record<string, IUser> = {}
    for (const u of [...(args.users || []), ...(args.boardUsers || []), ...(args.searchResults || [])]) {
        byId[u.id] = u
    }
    return buildPersonOptions({
        query: '',
        usageCounts: {},
        lookupUser: (id) => byId[id],
        boardUsers: [],
        labels,
        getDisplayName: (u) => u.username,
        ...args,
    })
}

// Flattens options to ["Group label: id1, id2", ...] (plain options as "id").
const shape = (options: PersonOptions): string[] => options.map((o) => {
    if ((o as PersonOptionGroup).options) {
        const group = o as PersonOptionGroup
        return `${group.label}: ${group.options.map((u) => u.id).join(', ')}`
    }
    return (o as IUser).id
})

describe('components/personSelectorOptions', () => {
    const alice = makeUser('alice', 'alice', {firstname: 'Alice', lastname: 'Anders'})
    const bob = makeUser('bob', 'bob', {nickname: 'Bobby'})
    const carol = makeUser('carol', 'carol', {lastname: 'Zimmer'})
    const dave = makeUser('dave', 'dave')
    const erin = makeUser('erin', 'erin')
    const frank = makeUser('frank', 'frank')

    describe('countPersonUsage', () => {
        const cardProperties = [
            template('p-person', 'person'),
            template('p-multi', 'multiPerson'),
            template('p-notify', 'personNotify'),
            template('p-multi-notify', 'multiPersonNotify'),
            template('p-select', 'select'),
            template('p-text', 'text'),
        ]

        test('counts every person-type property and ignores the others', () => {
            const cards = [
                makeCard({'p-person': 'alice', 'p-multi': ['bob', 'carol'], 'p-select': 'alice'}),
                makeCard({'p-notify': 'alice', 'p-multi-notify': ['carol'], 'p-text': 'bob'}),
                makeCard({'p-person': 'bob'}),
                makeCard({'p-person': 'alice'}),
            ]
            expect(countPersonUsage(cardProperties, cards)).toEqual({alice: 3, bob: 2, carol: 2})
        })

        test('counts a user once per multi-person value and skips empty values', () => {
            const cards = [
                makeCard({'p-multi': ['bob', 'bob', ''], 'p-person': ''}),
                makeCard({'p-multi': []}),
                makeCard({}),
            ]
            expect(countPersonUsage(cardProperties, cards)).toEqual({bob: 1})
        })

        test('returns nothing without person properties', () => {
            expect(countPersonUsage([template('p-text', 'text')], [makeCard({'p-text': 'alice'})])).toEqual({})
            expect(countPersonUsage(undefined, [makeCard({'p-person': 'alice'})])).toEqual({})
        })
    })

    describe('userMatchesQuery', () => {
        test('matches username, first, last, full name and nickname, case-insensitive', () => {
            expect(userMatchesQuery(alice, '')).toBe(true)
            expect(userMatchesQuery(alice, '  ')).toBe(true)
            expect(userMatchesQuery(alice, 'ALI')).toBe(true)
            expect(userMatchesQuery(alice, 'anders')).toBe(true)
            expect(userMatchesQuery(alice, 'alice and')).toBe(true)
            expect(userMatchesQuery(bob, 'bobby')).toBe(true)
            expect(userMatchesQuery(carol, 'zim')).toBe(true)
            expect(userMatchesQuery(carol, 'alice')).toBe(false)
        })

        test('copes with missing name fields', () => {
            const partial = {id: 'x', username: 'xavier'} as IUser
            expect(userMatchesQuery(partial, 'xav')).toBe(true)
            expect(userMatchesQuery(partial, 'zzz')).toBe(false)
        })
    })

    describe('buildPersonOptions', () => {
        test('orders used users by frequency, ties by display name, then the other members', () => {
            const options = build({
                usageCounts: {alice: 1, carol: 3, bob: 3},
                boardUsers: [frank, carol, alice, dave, bob],
            })
            expect(shape(options)).toEqual([
                'Used on this board: bob, carol, alice',
                'Board members: dave, frank',
            ])
        })

        test('sorts by the display name, not the username', () => {
            const options = build({
                boardUsers: [alice, bob, carol],
                getDisplayName: (u) => ({alice: 'Zed', bob: 'Mike', carol: 'adam'} as Record<string, string>)[u.id],
            })
            expect(shape(options)).toEqual(['Board members: carol, bob, alice'])
        })

        test('lists every user once: used, then members, then search results', () => {
            const options = build({
                usageCounts: {alice: 2, erin: 1},
                users: [erin],
                boardUsers: [alice, bob, carol],
                searchResults: [frank, alice, bob, dave, erin, dave],
            })
            expect(shape(options)).toEqual([
                'Used on this board: alice, erin',
                'Board members: bob, carol',
                'Not board members: dave, frank',
            ])
        })

        test('filters every local group by the query', () => {
            const options = build({
                query: 'an',
                usageCounts: {alice: 1, bob: 1},
                boardUsers: [alice, bob, carol, frank],
            })
            expect(shape(options)).toEqual([
                'Used on this board: alice',
                'Board members: frank',
            ])
        })

        test('matches nickname and last name while typing', () => {
            expect(shape(build({query: 'BOBBY', boardUsers: [alice, bob, carol]}))).toEqual(['Board members: bob'])
            expect(shape(build({query: 'zimm', boardUsers: [alice, bob, carol]}))).toEqual(['Board members: carol'])
        })

        test('keeps search hits in their own group even when the local fields do not match', () => {
            // e.g. full names hidden by the privacy settings but matched by the server
            const options = build({
                query: 'hidden',
                usageCounts: {carol: 4},
                boardUsers: [alice, bob, carol],
                searchResults: [bob, carol, dave],
            })
            expect(shape(options)).toEqual([
                'Used on this board: carol',
                'Board members: bob',
                'Not board members: dave',
            ])
        })

        test('skips used ids that cannot be resolved or are not allowed', () => {
            const options = build({
                usageCounts: {alice: 1, ghost: 5, erin: 9},
                boardUsers: [alice, bob],
                lookupUser: (id) => ({alice, bob} as Record<string, IUser>)[id],
            })
            expect(shape(options)).toEqual([
                'Used on this board: alice',
                'Board members: bob',
            ])
        })

        test('leaves out deactivated users unless asked to keep them', () => {
            const gone = makeUser('gone', 'gone', {delete_at: 123})
            const args = {
                usageCounts: {gone: 10, alice: 1},
                boardUsers: [alice, bob, gone],
                searchResults: [gone, dave],
            }
            expect(shape(build(args))).toEqual([
                'Used on this board: alice',
                'Board members: bob',
                'Not board members: dave',
            ])
            expect(shape(build({...args, includeInactive: true}))).toEqual([
                'Used on this board: gone, alice',
                'Board members: bob',
                'Not board members: dave',
            ])
        })

        test('omits empty groups and the others group without search results', () => {
            expect(shape(build({boardUsers: [alice]}))).toEqual(['Board members: alice'])
            expect(shape(build({boardUsers: [alice], searchResults: []}))).toEqual(['Board members: alice'])
            expect(shape(build({query: 'nobody', boardUsers: [alice], searchResults: []}))).toEqual([])
        })

        describe('me', () => {
            const me = makeUser('me-id', 'yuri', {firstname: 'Yuri'})

            test('puts "Me" first and keeps me out of the groups', () => {
                const options = build({
                    showMe: true,
                    me,
                    usageCounts: {'me-id': 10, alice: 1},
                    boardUsers: [me, alice, bob],
                })
                expect(shape(options)).toEqual([
                    'me-id',
                    'Used on this board: alice',
                    'Board members: bob',
                ])
                const meOption = options[0] as IUser
                expect(meOption.username).toBe('Me')
                expect(meOption.firstname).toBe('')
            })

            test('shows "Me" when the query matches the label or my own name', () => {
                const args = {showMe: true, me, boardUsers: [me, alice]}
                expect(shape(build({...args, query: 'me'}))).toEqual(['me-id'])
                expect(shape(build({...args, query: 'yur'}))).toEqual(['me-id'])
                expect(shape(build({...args, query: 'ali'}))).toEqual(['Board members: alice'])
            })

            test('treats me as a regular user without showMe', () => {
                const options = build({
                    me,
                    usageCounts: {'me-id': 2},
                    boardUsers: [me, alice],
                })
                expect(shape(options)).toEqual([
                    'Used on this board: me-id',
                    'Board members: alice',
                ])
            })
        })
    })
})
