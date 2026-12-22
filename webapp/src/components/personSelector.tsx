// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.


import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useIntl} from 'react-intl'
import Select from 'react-select/async'
import {CSSObject} from '@emotion/serialize'
import {createSelector} from '@reduxjs/toolkit'

import {ActionMeta} from 'react-select'

import {getSelectBaseStyle} from '../theme'
import {IUser} from '../user'
import {Utils} from '../utils'
import {Board} from '../blocks/board'
import {Card} from '../blocks/card'
import {RootState} from '../store'
import {useAppDispatch, useAppSelector} from '../store/hooks'
import {addKnownUsers, getBoardUsers, getBoardUsersList, getKnownUsers, getMe} from '../store/users'

import {ClientConfig} from '../config/clientConfig'
import {getClientConfig} from '../store/clientConfig'
import client from '../octoClient'

import GuestBadge from '../widgets/guestBadge'
import {PropertyType} from '../properties/types'

import {buildPersonOptions, countPersonUsage, PersonOptions, PersonUsageCounts} from './personSelectorOptions'

import './personSelector.scss'

const imageURLForUser = (window as any).Components?.imageURLForUser

type Props = {
    readOnly: boolean
    userIDs: string[]
    allowAddUsers: boolean
    property?: PropertyType
    emptyDisplayValue: string
    isMulti: boolean
    closeMenuOnSelect?: boolean
    showMe?: boolean

    // Board whose cards rank the suggestions; defaults to the current board.
    boardId?: string

    // Also suggest deactivated users (filters may need them).
    includeInactive?: boolean
    onChange: (items: any, action: ActionMeta<IUser>) => void
}

// How often each user is set in a person-type property of the board's
// cards. One memoised selector per board, shared by every picker on it, so
// the count runs once per change of the cards, not once per rendered picker.
// The previous result is kept while the counts are unchanged, so card edits
// that do not touch people do not re-render the pickers.
type UsageSelector = (state: RootState) => PersonUsageCounts
const noUsage: PersonUsageCounts = {}
const noUsageSelector: UsageSelector = () => noUsage
const sameCounts = (a: PersonUsageCounts, b: PersonUsageCounts): boolean => {
    const aKeys = Object.keys(a)
    return aKeys.length === Object.keys(b).length && aKeys.every((key) => a[key] === b[key])
}
const usageSelectors = new Map<string, UsageSelector>()
const getPersonUsageForBoard = (boardId: string): UsageSelector => {
    let selector = usageSelectors.get(boardId)
    if (!selector) {
        let last = noUsage
        selector = createSelector(
            (state: RootState): Board | undefined => state.boards?.boards?.[boardId],
            (state: RootState): Record<string, Card> | undefined => state.cards?.cards,
            (board, cards): PersonUsageCounts => {
                let counts = noUsage
                if (board && cards) {
                    const boardCards = Object.values(cards).filter((card) => card.boardId === boardId)
                    counts = countPersonUsage(board.cardProperties, boardCards)
                }
                if (!sameCounts(counts, last)) {
                    last = counts
                }
                return last
            },
        )
        usageSelectors.set(boardId, selector)
    }
    return selector
}

// Team user search shared by all pickers: one request per team and query
// for SEARCH_CACHE_TTL_MS, so a table full of person cells, or typing the
// same text again, does not hit the server again.
const SEARCH_CACHE_TTL_MS = 30 * 1000
const SEARCH_CACHE_MAX_ENTRIES = 50
const searchCache = new Map<string, {at: number, promise: Promise<IUser[]>}>()
const searchTeamUsersCached = (teamId: string, query: string): Promise<IUser[]> => {
    const key = `${teamId}|${query.trim().toLowerCase()}`
    const now = Date.now()
    const cached = searchCache.get(key)
    if (cached && now - cached.at < SEARCH_CACHE_TTL_MS) {
        return cached.promise
    }
    if (searchCache.size >= SEARCH_CACHE_MAX_ENTRIES) {
        searchCache.clear()
    }
    const excludeBots = true
    const promise = Promise.resolve().
        then(() => client.searchTeamUsers(query, excludeBots)).
        then((users) => users || []).
        catch(() => {
            searchCache.delete(key)
            return [] as IUser[]
        })
    searchCache.set(key, {at: now, promise})
    return promise
}

// Users referenced by cards but missing from the board members list are
// fetched once per page and kept in the users store (knownUsers).
const MAX_SINGLE_USER_FETCHES = 50
const requestedUserIds = new Set<string>()
const fetchUsersOnce = async (userIds: string[]): Promise<IUser[]> => {
    const ids = userIds.filter((id) => !requestedUserIds.has(id))
    if (ids.length === 0) {
        return []
    }
    ids.forEach((id) => requestedUserIds.add(id))
    try {
        const users = (await client.getUsersList(ids)) || []
        if (users.length > 0 || ids.length === 1) {
            return users
        }

        // The batch endpoint fails as a whole when a single id is unknown,
        // so retry one by one.
        const single = await Promise.all(ids.slice(0, MAX_SINGLE_USER_FETCHES).map((id) => {
            return Promise.resolve().then(() => client.getUsersList([id])).catch(() => [] as IUser[])
        }))
        return single.reduce((acc: IUser[], list) => acc.concat(list || []), [])
    } catch (e) {
        ids.forEach((id) => requestedUserIds.delete(id))
        return []
    }
}

// For tests.
export const resetPersonSelectorCaches = (): void => {
    usageSelectors.clear()
    searchCache.clear()
    requestedUserIds.clear()
}

const selectStyles = {
    ...getSelectBaseStyle(),
    option: (provided: CSSObject, state: {isFocused: boolean}): CSSObject => ({
        ...provided,
        background: state.isFocused ? 'rgba(var(--center-channel-color-rgb), 0.1)' : 'rgb(var(--center-channel-bg-rgb))',
        color: state.isFocused ? 'rgb(var(--center-channel-color-rgb))' : 'rgb(var(--center-channel-color-rgb))',
        padding: '8px',
    }),
    control: (): CSSObject => ({
        border: 0,
        width: '100%',
        margin: '0',
    }),
    valueContainer: (provided: CSSObject): CSSObject => ({
        ...provided,
        padding: 'unset',
        overflow: 'unset',
    }),
    singleValue: (provided: CSSObject): CSSObject => ({
        ...provided,
        position: 'static',
        top: 'unset',
        transform: 'unset',
        color: 'rgb(var(--center-channel-color-rgb))',
    }),
    menu: (provided: CSSObject): CSSObject => ({
        ...provided,
        width: 'unset',
        background: 'rgb(var(--center-channel-bg-rgb))',
        minWidth: '260px',
    }),
}

const PersonSelector = (props: Props): JSX.Element => {
    const {readOnly, userIDs, allowAddUsers, isMulti, closeMenuOnSelect = true, emptyDisplayValue, showMe = false, includeInactive = false, onChange} = props

    const clientConfig = useAppSelector<ClientConfig>(getClientConfig)
    const intl = useIntl()
    const dispatch = useAppDispatch()

    const boardUsersById = useAppSelector<{[key: string]: IUser}>(getBoardUsers)
    const boardUsers = useAppSelector<IUser[]>(getBoardUsersList)
    const boardUsersKey = Object.keys(boardUsersById) ? Utils.hashCode(JSON.stringify(Object.keys(boardUsersById))) : 0
    const me = useAppSelector<IUser|null>(getMe)
    const knownUsers = useAppSelector<{[key: string]: IUser}>(getKnownUsers)
    const currentBoardId = useAppSelector((state: RootState): string => state.boards?.current || '')
    const teamId = useAppSelector((state: RootState): string => state.teams?.currentId || '')
    const boardId = props.boardId || currentBoardId
    const usageSelector = useMemo(() => (readOnly ? noUsageSelector : getPersonUsageForBoard(boardId)), [readOnly, boardId])
    const usageCounts = useAppSelector(usageSelector)

    const formatOptionLabel = (user: any): JSX.Element => {
        if (!user) {
            return <div/>
        }
        let profileImg
        if (imageURLForUser) {
            profileImg = imageURLForUser(user.id)
        }

        return (
            <div
                key={user.id}
                className={isMulti ? 'MultiPerson-item' : 'Person-item'}
            >
                {profileImg && (
                    <img
                        alt='Person-avatar'
                        src={profileImg}
                    />
                )}
                {Utils.getUserDisplayName(user, clientConfig.teammateNameDisplay)}
                <GuestBadge show={Boolean(user?.is_guest)}/>
            </div>
        )
    }

    let users: IUser[] = []
    if (Object.keys(boardUsersById).length > 0) {
        users = userIDs.map((id) => boardUsersById[id])
    }

    // Users used on this board who are not board members (offered only when
    // non-members can be added): make sure their profiles are loaded.
    const missingUsedIds = useMemo((): string => {
        if (readOnly || !allowAddUsers) {
            return ''
        }
        return Object.keys(usageCounts).filter((id) => !boardUsersById[id] && !knownUsers[id]).sort().join(',')
    }, [readOnly, allowAddUsers, usageCounts, boardUsersById, knownUsers])

    useEffect(() => {
        if (!missingUsedIds) {
            return
        }
        fetchUsersOnce(missingUsedIds.split(',')).then((loaded) => {
            if (loaded.length > 0) {
                dispatch(addKnownUsers(loaded))
            }
        })
    }, [missingUsedIds, dispatch])

    // Team users for the empty query, i.e. "Not board members" before typing.
    const [emptyQueryOthers, setEmptyQueryOthers] = useState<IUser[] | undefined>(undefined)
    const mounted = useRef(true)
    useEffect(() => {
        mounted.current = true
        return () => {
            mounted.current = false
        }
    }, [])
    useEffect(() => {
        if (readOnly || !allowAddUsers) {
            return
        }
        searchTeamUsersCached(teamId, '').then((found) => {
            if (mounted.current) {
                setEmptyQueryOthers(found)
            }
        })
    }, [readOnly, allowAddUsers, teamId])

    const labels = useMemo(() => ({
        me: intl.formatMessage({id: 'PersonProperty.me', defaultMessage: 'Me'}),
        usedOnBoard: intl.formatMessage({id: 'PersonProperty.used-on-board', defaultMessage: 'Used on this board'}),
        boardMembers: intl.formatMessage({id: 'PersonProperty.board-members', defaultMessage: 'Board members'}),
        others: intl.formatMessage({id: 'PersonProperty.non-board-members', defaultMessage: 'Not board members'}),
    }), [intl])

    const getDisplayName = useCallback((user: IUser): string => Utils.getUserDisplayName(user, clientConfig.teammateNameDisplay), [clientConfig.teammateNameDisplay])

    const lookupUser = useCallback((id: string): IUser | undefined => {
        return boardUsersById[id] || (allowAddUsers ? knownUsers[id] : undefined)
    }, [boardUsersById, knownUsers, allowAddUsers])

    const buildOptions = useCallback((query: string, searchResults?: IUser[]): PersonOptions => buildPersonOptions({
        query,
        usageCounts,
        lookupUser,
        boardUsers,
        searchResults: allowAddUsers ? (searchResults || []) : undefined,
        me,
        showMe,
        includeInactive,
        labels,
        getDisplayName,
    }), [usageCounts, lookupUser, boardUsers, allowAddUsers, me, showMe, includeInactive, labels, getDisplayName])

    // Options before typing; recomputed when the cards or members change.
    const defaultOptions = useMemo(() => (readOnly ? [] : buildOptions('', emptyQueryOthers)), [readOnly, buildOptions, emptyQueryOthers])

    // Options while typing: the local groups filtered by the query, plus the
    // team search for everyone else.
    const loadOptions = useCallback(async (value: string): Promise<PersonOptions> => {
        if (!allowAddUsers) {
            return buildOptions(value)
        }
        const searchResults = await searchTeamUsersCached(teamId, value)
        return buildOptions(value, searchResults)
    }, [allowAddUsers, buildOptions, teamId])

    let primaryClass = 'Person'
    if (isMulti) {
        primaryClass = 'MultiPerson'
    }
    let secondaryClass = ''
    if (props.property) {
        secondaryClass = ` ${props.property.valueClassName(readOnly)}`
    }

    if (readOnly) {
        return (
            <div className={`${primaryClass}${secondaryClass}`}>
                {users.map((user) => formatOptionLabel(user))}
            </div>
        )
    }

    return (
        <>
            <Select
                key={boardUsersKey}
                loadOptions={loadOptions}
                isMulti={isMulti}
                defaultOptions={defaultOptions}
                isLoading={allowAddUsers && emptyQueryOthers === undefined && defaultOptions.length === 0}
                isSearchable={true}
                isClearable={true}
                backspaceRemovesValue={true}
                closeMenuOnSelect={closeMenuOnSelect}
                className={`${primaryClass}${secondaryClass}`}
                classNamePrefix={'react-select'}
                formatOptionLabel={formatOptionLabel}
                styles={selectStyles}
                placeholder={emptyDisplayValue}
                getOptionLabel={(o: IUser) => o.username}
                getOptionValue={(a: IUser) => a.id}
                value={users}
                onChange={onChange}
            />
        </>
    )
}

export default PersonSelector
