// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Header control for the Gantt view's milestone property. Lists every
// task / multiTask property on the board; a card whose chosen property
// points at another card in the view is drawn as a diamond on that card's
// row instead of as its own row (e.g. payment stages on their contract).
// Mirrors the pattern of "Linked by" / "Progress by".

import React from 'react'
import {FormattedMessage, useIntl} from 'react-intl'

import {IPropertyTemplate} from '../../blocks/board'
import {BoardView} from '../../blocks/boardView'
import mutator from '../../mutator'
import Button from '../../widgets/buttons/button'
import Menu from '../../widgets/menu'
import MenuWrapper from '../../widgets/menuWrapper'
import CheckIcon from '../../widgets/icons/check'

type Props = {
    properties: readonly IPropertyTemplate[]
    activeView: BoardView
    milestoneOfPropertyName?: string
}

const isTaskRefProperty = (t: IPropertyTemplate): boolean => (
    t.type === 'task' || t.type === 'multiTask'
)

const ViewHeaderMilestonesMenu = (props: Props) => {
    const {properties, activeView, milestoneOfPropertyName} = props
    const intl = useIntl()

    const taskProperties = properties?.filter(isTaskRefProperty) || []
    const noneLabel = intl.formatMessage({id: 'ViewHeader.milestones-none', defaultMessage: 'None'})
    const currentId = activeView.fields.milestoneOfPropertyId

    return (
        <MenuWrapper>
            <Button>
                <FormattedMessage
                    id='ViewHeader.milestones'
                    defaultMessage='Milestones: {property}'
                    values={{
                        property: (
                            <span
                                style={{color: 'rgb(var(--center-channel-color-rgb))'}}
                                id='milestonesLabel'
                            >
                                {milestoneOfPropertyName || noneLabel}
                            </span>
                        ),
                    }}
                />
            </Button>
            <Menu>
                <Menu.Text
                    key={'__none'}
                    id={'__none'}
                    name={noneLabel}
                    rightIcon={!currentId ? <CheckIcon/> : undefined}
                    onClick={() => {
                        if (!currentId) {
                            return
                        }
                        mutator.changeViewMilestoneOfPropertyId(activeView.boardId, activeView.id, currentId, undefined)
                    }}
                />
                {taskProperties.map((p: IPropertyTemplate) => (
                    <Menu.Text
                        key={p.id}
                        id={p.id}
                        name={p.name}
                        rightIcon={currentId === p.id ? <CheckIcon/> : undefined}
                        onClick={(id) => {
                            if (currentId === id) {
                                return
                            }
                            mutator.changeViewMilestoneOfPropertyId(activeView.boardId, activeView.id, currentId, id)
                        }}
                    />
                ))}
                {taskProperties.length === 0 && (
                    <Menu.Text
                        key={'__no-task-property'}
                        id={'__no-task-property'}
                        name={intl.formatMessage({
                            id: 'ViewHeader.milestones-empty',
                            defaultMessage: 'No task properties on this board',
                        })}
                        onClick={() => {}}
                    />
                )}
            </Menu>
        </MenuWrapper>
    )
}

export default React.memo(ViewHeaderMilestonesMenu)
