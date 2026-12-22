// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Header controls for the Cashflow view: which date / number / grouping /
// currency properties the money matrix is built from. Same shape as
// "Display by" / "Color by": a button naming the current pick and a menu
// of the board's properties of the allowed types. Colours reuse the
// shared "Color by" menu (colorPropertyId).

import React from 'react'
import {FormattedMessage, useIntl} from 'react-intl'

import {IPropertyTemplate} from '../../blocks/board'
import {BoardView} from '../../blocks/boardView'
import mutator from '../../mutator'
import Button from '../../widgets/buttons/button'
import Menu from '../../widgets/menu'
import MenuWrapper from '../../widgets/menuWrapper'
import CheckIcon from '../../widgets/icons/check'
import {
    isCashflowAmountPropertyType,
    isCashflowCurrencyPropertyType,
    isCashflowDatePropertyType,
    isCashflowRowPropertyType,
    resolveCashflowDateProperty,
} from '../cashflow/cashflowModel'

type Props = {
    properties: readonly IPropertyTemplate[]
    activeView: BoardView
}

type PickerProps = {
    // Renders the button text around the current property's name.
    renderButton: (property: React.ReactNode) => React.ReactNode
    labelElementId: string
    candidates: IPropertyTemplate[]
    currentId?: string
    // Adds a "None" entry that clears the pick.
    allowNone: boolean
    emptyText: string
    onPick: (id: string | undefined) => void
}

const PropertyPickerMenu = (props: PickerProps): JSX.Element => {
    const {renderButton, labelElementId, candidates, currentId, allowNone, emptyText, onPick} = props
    const intl = useIntl()
    const noneLabel = intl.formatMessage({id: 'ViewHeader.cashflow-none', defaultMessage: 'None'})
    const current = candidates.find((p) => p.id === currentId)

    return (
        <MenuWrapper>
            <Button>
                {renderButton(
                    <span
                        style={{color: 'rgb(var(--center-channel-color-rgb))'}}
                        id={labelElementId}
                    >
                        {current?.name || noneLabel}
                    </span>,
                )}
            </Button>
            <Menu>
                {allowNone &&
                    <Menu.Text
                        key='__none'
                        id='__none'
                        name={noneLabel}
                        rightIcon={current ? undefined : <CheckIcon/>}
                        onClick={() => {
                            if (current) {
                                onPick(undefined)
                            }
                        }}
                    />
                }
                {candidates.map((p) => (
                    <Menu.Text
                        key={p.id}
                        id={p.id}
                        name={p.name}
                        rightIcon={current?.id === p.id ? <CheckIcon/> : undefined}
                        onClick={(id) => {
                            if (current?.id !== id) {
                                onPick(id)
                            }
                        }}
                    />
                ))}
                {candidates.length === 0 &&
                    <Menu.Text
                        key='__empty'
                        id='__empty'
                        name={emptyText}
                        onClick={() => {}}
                    />
                }
            </Menu>
        </MenuWrapper>
    )
}

export const ViewHeaderCashflowDateByMenu = React.memo((props: Props): JSX.Element => {
    const {properties, activeView} = props
    const intl = useIntl()
    const current = resolveCashflowDateProperty(properties || [], activeView.fields.dateDisplayPropertyId)
    return (
        <PropertyPickerMenu
            renderButton={(property) => (
                <FormattedMessage
                    id='ViewHeader.cashflow-date-by'
                    defaultMessage='Date by: {property}'
                    values={{property}}
                />
            )}
            labelElementId='cashflowDateByLabel'
            candidates={(properties || []).filter((p) => isCashflowDatePropertyType(p.type))}
            currentId={current?.id}
            allowNone={false}
            emptyText={intl.formatMessage({id: 'ViewHeader.cashflow-date-by-empty', defaultMessage: 'No date or deadline properties on this board'})}
            onPick={(id) => {
                if (id) {
                    mutator.changeViewDateDisplayPropertyId(activeView.boardId, activeView.id, activeView.fields.dateDisplayPropertyId, id)
                }
            }}
        />
    )
})

export const ViewHeaderCashflowAmountMenu = React.memo((props: Props): JSX.Element => {
    const {properties, activeView} = props
    const intl = useIntl()
    const oldId = activeView.fields.cashflowAmountPropertyId
    return (
        <PropertyPickerMenu
            renderButton={(property) => (
                <FormattedMessage
                    id='ViewHeader.cashflow-amount'
                    defaultMessage='Amount: {property}'
                    values={{property}}
                />
            )}
            labelElementId='cashflowAmountLabel'
            candidates={(properties || []).filter((p) => isCashflowAmountPropertyType(p.type))}
            currentId={oldId}
            allowNone={false}
            emptyText={intl.formatMessage({id: 'ViewHeader.cashflow-amount-empty', defaultMessage: 'No number properties on this board'})}
            onPick={(id) => mutator.changeViewCashflowAmountPropertyId(activeView.boardId, activeView.id, oldId, id)}
        />
    )
})

export const ViewHeaderCashflowRowsByMenu = React.memo((props: Props): JSX.Element => {
    const {properties, activeView} = props
    const intl = useIntl()
    const oldId = activeView.fields.cashflowRowPropertyId
    return (
        <PropertyPickerMenu
            renderButton={(property) => (
                <FormattedMessage
                    id='ViewHeader.cashflow-rows-by'
                    defaultMessage='Rows by: {property}'
                    values={{property}}
                />
            )}
            labelElementId='cashflowRowsByLabel'
            candidates={(properties || []).filter((p) => isCashflowRowPropertyType(p.type))}
            currentId={oldId}
            allowNone={true}
            emptyText={intl.formatMessage({id: 'ViewHeader.cashflow-rows-by-empty', defaultMessage: 'No select, person or task properties on this board'})}
            onPick={(id) => mutator.changeViewCashflowRowPropertyId(activeView.boardId, activeView.id, oldId, id)}
        />
    )
})

export const ViewHeaderCashflowCurrencyMenu = React.memo((props: Props): JSX.Element => {
    const {properties, activeView} = props
    const intl = useIntl()
    const oldId = activeView.fields.cashflowCurrencyPropertyId
    return (
        <PropertyPickerMenu
            renderButton={(property) => (
                <FormattedMessage
                    id='ViewHeader.cashflow-currency'
                    defaultMessage='Currency: {property}'
                    values={{property}}
                />
            )}
            labelElementId='cashflowCurrencyLabel'
            candidates={(properties || []).filter((p) => isCashflowCurrencyPropertyType(p.type))}
            currentId={oldId}
            allowNone={true}
            emptyText={intl.formatMessage({id: 'ViewHeader.cashflow-currency-empty', defaultMessage: 'No select properties on this board'})}
            onPick={(id) => mutator.changeViewCashflowCurrencyPropertyId(activeView.boardId, activeView.id, oldId, id)}
        />
    )
})
