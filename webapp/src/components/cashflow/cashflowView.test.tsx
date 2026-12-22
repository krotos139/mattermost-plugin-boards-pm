// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react'
import {act, fireEvent, render, screen, within} from '@testing-library/react'
import {Provider as ReduxProvider} from 'react-redux'
import '@testing-library/jest-dom'

import {IPropertyTemplate} from '../../blocks/board'
import {Card} from '../../blocks/card'
import mutator from '../../mutator'
import {TestBlockFactory} from '../../test/testBlockFactory'
import {mockStateStore, wrapIntl} from '../../testUtils'

import CashflowView from './cashflowView'

jest.mock('../../mutator')

const mockedMutator = mutator as jest.Mocked<typeof mutator>

const day = (y: number, m: number, d: number): string => JSON.stringify({from: Date.UTC(y, m - 1, d, 12)})

describe('components/cashflow/cashflowView', () => {
    const board = TestBlockFactory.createBoard()
    const props: IPropertyTemplate[] = [
        {id: 'date', name: 'Due', type: 'date', options: []},
        {id: 'amount', name: 'Amount', type: 'number', options: []},
        {id: 'contract', name: 'Contract', type: 'task', options: []},
        {id: 'currency', name: 'Currency', type: 'select', options: [{id: 'usd', value: 'USD', color: 'propColorDefault'}, {id: 'rsd', value: 'RSD', color: 'propColorDefault'}]},
        {id: 'status', name: 'Status', type: 'select', options: [{id: 'plan', value: 'Plan', color: 'propColorGray'}, {id: 'paid', value: 'Paid', color: 'propColorGreen'}]},
    ]
    board.cardProperties = props

    const makeCard = (id: string, title: string, properties: Record<string, string>): Card => {
        const c = TestBlockFactory.createCard(board)
        c.id = id
        c.title = title
        c.fields.properties = properties
        return c
    }

    // Contract cards: not passed to the view (filtered out) but on the board.
    const tis = makeCard('tis', 'TIS contract', {})
    const kf = makeCard('kf', 'KF contract', {})
    const cards = [
        makeCard('p1', 'TIS-039', {date: day(2027, 1, 5), amount: '64460', contract: 'tis', currency: 'usd', status: 'paid'}),
        makeCard('p2', 'TIS-040', {date: day(2027, 2, 5), amount: '64000', contract: 'tis', currency: 'usd', status: 'plan'}),
        makeCard('p3', 'KF Jan', {date: day(2027, 1, 20), amount: '95297', contract: 'kf', currency: 'rsd', status: 'plan'}),
        makeCard('p4', 'No amount yet', {date: day(2027, 1, 1), contract: 'kf', currency: 'rsd'}),
    ]

    const view = TestBlockFactory.createBoardView(board)
    view.fields.viewType = 'cashflow'
    view.fields.dateDisplayPropertyId = 'date'
    view.fields.cashflowAmountPropertyId = 'amount'
    view.fields.cashflowRowPropertyId = 'contract'
    view.fields.cashflowCurrencyPropertyId = 'currency'
    view.fields.colorPropertyId = 'status'
    view.fields.cashflowStartMonth = '2027-01'
    view.fields.cashflowMonthCount = 3

    const state = {
        teams: {current: {id: 'team-id'}},
        boards: {
            current: board.id,
            boards: {[board.id]: board},
            myBoardMemberships: {[board.id]: {userId: 'user_id_1', schemeAdmin: true}},
        },
        cards: {
            current: '',
            cards: Object.fromEntries([tis, kf, ...cards].map((c) => [c.id, c])),
            templates: {},
        },
        users: {boardUsers: {}},
        clientConfig: {value: {teammateNameDisplay: 'username'}},
    }
    const store = mockStateStore([], state)

    const renderView = (readonly = false, showCard = jest.fn(), v = view) => render(wrapIntl(
        <ReduxProvider store={store}>
            <CashflowView
                board={board}
                cards={cards}
                activeView={v}
                readonly={readonly}
                showCard={showCard}
            />
        </ReduxProvider>,
    ))

    beforeAll(() => {
        const portal = document.createElement('div')
        portal.id = 'focalboard-root-portal'
        document.body.appendChild(portal)
    })

    beforeEach(() => {
        jest.clearAllMocks()
        jest.useRealTimers()
    })

    test('shows rows by contract title with per-currency sums and totals', () => {
        const {container} = renderView()
        const rows = container.querySelectorAll('tbody tr')
        expect(Array.from(rows).map((r) => r.querySelector('th')?.textContent)).toEqual(['TIS contract', 'KF contract'])

        const tisCells = rows[0].querySelectorAll('td')
        expect(tisCells[0].textContent).toBe('64,460USD')
        expect(tisCells[1].textContent).toBe('64,000USD')
        expect(tisCells[2].textContent).toBe('')
        expect(tisCells[3].textContent).toBe('128,460USD')

        const totals = container.querySelectorAll('tfoot tr')
        expect(Array.from(totals).map((r) => r.querySelector('th')?.textContent)).toEqual(['Total USD', 'Total RSD'])
        expect(totals[1].querySelectorAll('td')[0].textContent).toBe('95,297RSD')
        expect(totals[1].querySelectorAll('td')[3].textContent).toBe('95,297RSD')

        expect(screen.getByText('1 card without date or amount')).toBeInTheDocument()
        // Colour bar segments come from the Status options.
        expect(tisCells[0].querySelector('.CashflowBar__seg.CashflowColor--propColorGreen')).not.toBeNull()
    })

    test('clicking a cell lists its cards; clicking a card opens it', () => {
        const showCard = jest.fn()
        const {container} = renderView(false, showCard)
        const cell = container.querySelectorAll('tbody tr')[0].querySelectorAll('td')[0]
        fireEvent.click(cell)
        const dialog = screen.getByRole('dialog')
        expect(within(dialog).getByText('TIS-039')).toBeInTheDocument()
        expect(within(dialog).getByText(/Paid/)).toBeInTheDocument()
        fireEvent.click(within(dialog).getByText('TIS-039'))
        expect(showCard).toHaveBeenCalledWith('p1')
        expect(screen.queryByRole('dialog')).toBeNull()
    })

    test('moving the range saves it to the view when the user can edit', () => {
        jest.useFakeTimers()
        const {container} = renderView(false)
        fireEvent.click(screen.getByTitle('Next month'))
        expect(container.querySelector('.CashflowToolbar__range')?.textContent).toBe('Feb 2027 – Apr 2027')
        act(() => {
            jest.runAllTimers()
        })
        expect(mockedMutator.changeViewCashflowRange).toHaveBeenCalledWith(
            board.id, view.id, {startMonth: '2027-01', monthCount: 3}, {startMonth: '2027-02', monthCount: 3},
        )
    })

    test('read-only viewers can move the range but nothing is saved', () => {
        jest.useFakeTimers()
        const {container} = renderView(true)
        fireEvent.click(screen.getByTitle('Previous month'))
        expect(container.querySelector('.CashflowToolbar__range')?.textContent).toBe('Dec 2026 – Feb 2027')
        act(() => {
            jest.runAllTimers()
        })
        expect(mockedMutator.changeViewCashflowRange).not.toHaveBeenCalled()
    })

    test('asks for an amount property when none is picked', () => {
        const unconfigured = {...view, fields: {...view.fields, cashflowAmountPropertyId: undefined}}
        renderView(false, jest.fn(), unconfigured)
        expect(screen.getByText('Pick a number property in "Amount" to see the cashflow.')).toBeInTheDocument()
    })
})
