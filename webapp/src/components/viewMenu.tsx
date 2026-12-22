// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React, {useCallback} from 'react'
import {injectIntl, IntlShape} from 'react-intl'
import {generatePath, useHistory, useRouteMatch} from 'react-router-dom'

import {Board, IPropertyTemplate} from '../blocks/board'
import {BoardView, createBoardView, IViewType} from '../blocks/boardView'
import {Constants, Permission} from '../constants'
import mutator from '../mutator'
import TelemetryClient, {TelemetryActions, TelemetryCategory} from '../telemetry/telemetryClient'
import {Block} from '../blocks/block'
import {IDType, Utils} from '../utils'
import AddIcon from '../widgets/icons/add'
import BoardIcon from '../widgets/icons/board'
import CalendarIcon from '../widgets/icons/calendar'
import DeleteIcon from '../widgets/icons/delete'
import DuplicateIcon from '../widgets/icons/duplicate'
import GalleryIcon from '../widgets/icons/gallery'
import GanttIcon from '../widgets/icons/gantt'
import HierarchyIcon from '../widgets/icons/hierarchy'
import CFDIcon from '../widgets/icons/cfd'
import CashflowIcon from '../widgets/icons/cashflow'
import SchedulerIcon from '../widgets/icons/scheduler'
import ResourceIcon from '../widgets/icons/resource'
import TableIcon from '../widgets/icons/table'
import Menu from '../widgets/menu'

import BoardPermissionGate from './permissions/boardPermissionGate'
import {defaultCashflowViewFields} from './cashflow/cashflowModel'
import './viewMenu.scss'

type Props = {
    board: Board
    activeView: BoardView
    views: BoardView[]
    intl: IntlShape
    readonly: boolean
}

const ViewMenu = (props: Props) => {
    const history = useHistory()
    const match = useRouteMatch()

    const showView = useCallback((viewId) => {
        let newPath = generatePath(Utils.getBoardPagePath(match.path), {...match.params, viewId: viewId || ''})
        if (props.readonly) {
            newPath += `?r=${Utils.getReadToken()}`
        }
        history.push(newPath)
    }, [match, history])

    const handleDuplicateView = useCallback(() => {
        const {board, activeView} = props
        Utils.log('duplicateView')

        TelemetryClient.trackEvent(TelemetryCategory, TelemetryActions.DuplicateBoardView, {board: board.id, view: activeView.id})
        const currentViewId = activeView.id
        const newView = createBoardView(activeView)
        newView.title = `${activeView.title} copy`
        newView.id = Utils.createGuid(IDType.View)
        mutator.insertBlock(
            newView.boardId,
            newView,
            'duplicate view',
            async (block: Block) => {
                // This delay is needed because WSClient has a default 100 ms notification delay before updates
                setTimeout(() => {
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(currentViewId)
            },
        )
    }, [props.activeView, showView])

    const handleDeleteView = useCallback(() => {
        const {board, activeView, views} = props
        Utils.log('deleteView')
        TelemetryClient.trackEvent(TelemetryCategory, TelemetryActions.DeleteBoardView, {board: board.id, view: activeView.id})
        const view = activeView
        const nextView = views.find((o) => o.id !== view.id)
        mutator.deleteBlock(view, 'delete view')
        if (nextView) {
            showView(nextView.id)
        }
    }, [props.views, props.activeView, showView])

    const handleViewClick = useCallback((id: string) => {
        const {views} = props
        Utils.log('view ' + id)
        const view = views.find((o) => o.id === id)
        Utils.assert(view, `view not found: ${id}`)
        if (view) {
            showView(view.id)
        }
    }, [props.views, showView])

    const handleAddViewBoard = useCallback(() => {
        const {board, activeView, intl} = props
        Utils.log('addview-board')

        TelemetryClient.trackEvent(TelemetryCategory, TelemetryActions.CreateBoardView, {board: board.id, view: activeView.id})
        const view = createBoardView()
        view.title = intl.formatMessage({id: 'View.NewBoardTitle', defaultMessage: 'Board view'})
        view.fields.viewType = 'board'
        view.boardId = board.id

        const oldViewId = activeView.id

        mutator.insertBlock(
            view.boardId,
            view,
            'add view',
            async (block: Block) => {
                // This delay is needed because WSClient has a default 100 ms notification delay before updates
                setTimeout(() => {
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(oldViewId)
            })
    }, [props.activeView, props.board, props.intl, showView])

    const handleAddViewTable = useCallback(() => {
        const {board, activeView, intl} = props

        Utils.log('addview-table')

        const view = createBoardView()
        view.title = intl.formatMessage({id: 'View.NewTableTitle', defaultMessage: 'Table view'})
        view.fields.viewType = 'table'
        view.boardId = board.id
        view.fields.visiblePropertyIds = board.cardProperties.map((o: IPropertyTemplate) => o.id)
        view.fields.columnWidths = {}
        view.fields.columnWidths[Constants.titleColumnId] = Constants.defaultTitleColumnWidth

        const oldViewId = activeView.id

        mutator.insertBlock(
            view.boardId,
            view,
            'add view',
            async (block: Block) => {
                // This delay is needed because WSClient has a default 100 ms notification delay before updates
                setTimeout(() => {
                    Utils.log(`showView: ${block.id}`)
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(oldViewId)
            })
    }, [props.activeView, props.board, props.intl, showView])

    const handleAddViewGallery = useCallback(() => {
        const {board, activeView, intl} = props

        Utils.log('addview-gallery')

        const view = createBoardView()
        view.title = intl.formatMessage({id: 'View.NewGalleryTitle', defaultMessage: 'Gallery view'})
        view.fields.viewType = 'gallery'
        view.boardId = board.id
        view.fields.visiblePropertyIds = [Constants.titleColumnId]

        const oldViewId = activeView.id

        mutator.insertBlock(
            view.boardId,
            view,
            'add view',
            async (block: Block) => {
                // This delay is needed because WSClient has a default 100 ms notification delay before updates
                setTimeout(() => {
                    Utils.log(`showView: ${block.id}`)
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(oldViewId)
            })
    }, [props.board, props.activeView, props.intl, showView])

    const handleAddViewCalendar = useCallback(() => {
        const {board, activeView, intl} = props

        Utils.log('addview-calendar')

        const view = createBoardView()
        view.title = intl.formatMessage({id: 'View.NewCalendarTitle', defaultMessage: 'Calendar view'})
        view.fields.viewType = 'calendar'
        view.parentId = board.id
        view.boardId = board.id
        view.fields.visiblePropertyIds = [Constants.titleColumnId]

        const oldViewId = activeView.id

        // Find first date property
        view.fields.dateDisplayPropertyId = board.cardProperties.find((o: IPropertyTemplate) => o.type === 'date')?.id

        mutator.insertBlock(
            view.boardId,
            view,
            'add view',
            async (block: Block) => {
                // This delay is needed because WSClient has a default 100 ms notification delay before updates
                setTimeout(() => {
                    Utils.log(`showView: ${block.id}`)
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(oldViewId)
            })
    }, [props.board, props.activeView, props.intl, showView])

    const handleAddViewGantt = useCallback(() => {
        const {board, activeView, intl} = props

        Utils.log('addview-gantt')

        const view = createBoardView()
        view.title = intl.formatMessage({id: 'View.NewGanttTitle', defaultMessage: 'Timeline view'})
        view.fields.viewType = 'gantt'
        view.parentId = board.id
        view.boardId = board.id
        view.fields.visiblePropertyIds = [Constants.titleColumnId]

        const oldViewId = activeView.id

        view.fields.dateDisplayPropertyId = board.cardProperties.find((o: IPropertyTemplate) => o.type === 'date')?.id
        // Pre-pick the first task / multiTask property as the dependency
        // source so a fresh Timeline view already has arrows drawn if the
        // user has set up a relation field. They can switch via "Linked by".
        view.fields.linkedByPropertyId = board.cardProperties.find((o: IPropertyTemplate) => o.type === 'task' || o.type === 'multiTask')?.id

        mutator.insertBlock(
            view.boardId,
            view,
            'add view',
            async (block: Block) => {
                setTimeout(() => {
                    Utils.log(`showView: ${block.id}`)
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(oldViewId)
            })
    }, [props.board, props.activeView, props.intl, showView])

    const handleAddViewHierarchy = useCallback(() => {
        const {board, activeView, intl} = props

        Utils.log('addview-hierarchy')

        const view = createBoardView()
        view.title = intl.formatMessage({id: 'View.NewHierarchyTitle', defaultMessage: 'Hierarchy view'})
        view.fields.viewType = 'hierarchy'
        view.parentId = board.id
        view.boardId = board.id
        view.fields.visiblePropertyIds = [Constants.titleColumnId]

        const oldViewId = activeView.id

        // Pre-pick the first task / multiTask property as the source of
        // parent-child links so a fresh Hierarchy view already has edges
        // drawn if the user has set up a relation field.
        view.fields.hierarchyPropertyId = board.cardProperties.find((o: IPropertyTemplate) =>
            o.type === 'task' || o.type === 'multiTask')?.id
        view.fields.hierarchyLayout = 'TB'
        // Default the node tint to the first select / multiSelect on the
        // board (commonly "Status"); user can change in the header.
        view.fields.hierarchyColorPropertyId = board.cardProperties.find((o: IPropertyTemplate) =>
            o.type === 'select' || o.type === 'multiSelect')?.id

        mutator.insertBlock(
            view.boardId,
            view,
            'add view',
            async (block: Block) => {
                setTimeout(() => {
                    Utils.log(`showView: ${block.id}`)
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(oldViewId)
            })
    }, [props.board, props.activeView, props.intl, showView])

    const handleAddViewCFD = useCallback(() => {
        const {board, activeView, intl} = props

        Utils.log('addview-cfd')

        const view = createBoardView()
        view.title = intl.formatMessage({id: 'View.NewCFDTitle', defaultMessage: 'CFD view'})
        view.fields.viewType = 'cfd'
        view.parentId = board.id
        view.boardId = board.id
        view.fields.visiblePropertyIds = [Constants.titleColumnId]

        const oldViewId = activeView.id

        // Pre-pick the first select / multiSelect (commonly "Status") so a
        // fresh CFD view renders something out of the gate. Falls through
        // to the first person property if there are no selects on the board.
        view.fields.cfdPropertyId = board.cardProperties.find((o: IPropertyTemplate) =>
            o.type === 'select' || o.type === 'multiSelect')?.id ||
            board.cardProperties.find((o: IPropertyTemplate) =>
                o.type === 'person' || o.type === 'multiPerson' ||
                o.type === 'personNotify' || o.type === 'multiPersonNotify')?.id
        view.fields.cfdDateRange = 'last30'

        mutator.insertBlock(
            view.boardId,
            view,
            'add view',
            async (block: Block) => {
                setTimeout(() => {
                    Utils.log(`showView: ${block.id}`)
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(oldViewId)
            })
    }, [props.board, props.activeView, props.intl, showView])

    const handleAddViewResource = useCallback(() => {
        const {board, activeView, intl} = props

        Utils.log('addview-resource')

        const view = createBoardView()
        view.title = intl.formatMessage({id: 'View.NewResourceTitle', defaultMessage: 'Resource view'})
        view.fields.viewType = 'resource'
        view.parentId = board.id
        view.boardId = board.id
        view.fields.visiblePropertyIds = [Constants.titleColumnId]

        const oldViewId = activeView.id

        // Pre-pick a sensible default for both axes so a fresh Resource view
        // is non-empty out of the gate when the board already has matching
        // properties. The user can swap either via the header menus.
        view.fields.dateDisplayPropertyId = board.cardProperties.find((o: IPropertyTemplate) => o.type === 'date')?.id
        view.fields.resourcePropertyId = board.cardProperties.find((o: IPropertyTemplate) =>
            o.type === 'person' ||
            o.type === 'multiPerson' ||
            o.type === 'personNotify' ||
            o.type === 'multiPersonNotify')?.id

        mutator.insertBlock(
            view.boardId,
            view,
            'add view',
            async (block: Block) => {
                setTimeout(() => {
                    Utils.log(`showView: ${block.id}`)
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(oldViewId)
            })
    }, [props.board, props.activeView, props.intl, showView])

    const handleAddViewScheduler = useCallback(() => {
        const {board, activeView, intl} = props

        Utils.log('addview-scheduler')

        const view = createBoardView()
        view.title = intl.formatMessage({id: 'View.NewSchedulerTitle', defaultMessage: 'Scheduler view'})
        view.fields.viewType = 'scheduler'
        view.parentId = board.id
        view.boardId = board.id
        view.fields.visiblePropertyIds = [Constants.titleColumnId]

        const oldViewId = activeView.id

        // Pre-pick the first date property so a fresh Scheduler view renders
        // a useful grid out of the gate. Color stays unset — the user can
        // pick one via the "Color by" header menu, and unset events fall
        // back to the (no value) calendar entry inside the view.
        view.fields.dateDisplayPropertyId = board.cardProperties.find((o: IPropertyTemplate) => o.type === 'date')?.id

        mutator.insertBlock(
            view.boardId,
            view,
            'add view',
            async (block: Block) => {
                setTimeout(() => {
                    Utils.log(`showView: ${block.id}`)
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(oldViewId)
            })
    }, [props.board, props.activeView, props.intl, showView])

    const handleAddViewCashflow = useCallback(() => {
        const {board, activeView, intl} = props

        Utils.log('addview-cashflow')

        const view = createBoardView()
        view.title = intl.formatMessage({id: 'View.NewCashflowTitle', defaultMessage: 'Cashflow view'})
        view.fields.viewType = 'cashflow'
        view.parentId = board.id
        view.boardId = board.id
        view.fields.visiblePropertyIds = [Constants.titleColumnId]

        const oldViewId = activeView.id

        // Pre-pick the date, the amount, the contract link (first task
        // property), a currency-looking select and a status-like select for
        // the part colours, so a payments board renders right away. The
        // month range stays unset: it follows today until the user moves it.
        Object.assign(view.fields, defaultCashflowViewFields(board.cardProperties || []))

        mutator.insertBlock(
            view.boardId,
            view,
            'add view',
            async (block: Block) => {
                setTimeout(() => {
                    Utils.log(`showView: ${block.id}`)
                    showView(block.id)
                }, 120)
            },
            async () => {
                showView(oldViewId)
            })
    }, [props.board, props.activeView, props.intl, showView])

    const {views, intl} = props

    const duplicateViewText = intl.formatMessage({
        id: 'View.DuplicateView',
        defaultMessage: 'Duplicate view',
    })
    const deleteViewText = intl.formatMessage({
        id: 'View.DeleteView',
        defaultMessage: 'Delete view',
    })
    const addViewText = intl.formatMessage({
        id: 'View.AddView',
        defaultMessage: 'Add view',
    })
    const boardText = intl.formatMessage({
        id: 'View.Board',
        defaultMessage: 'Board',
    })
    const tableText = intl.formatMessage({
        id: 'View.Table',
        defaultMessage: 'Table',
    })
    const galleryText = intl.formatMessage({
        id: 'View.Gallery',
        defaultMessage: 'Gallery',
    })

    const iconForViewType = (viewType: IViewType) => {
        switch (viewType) {
        case 'board': return <BoardIcon/>
        case 'table': return <TableIcon/>
        case 'gallery': return <GalleryIcon/>
        case 'calendar': return <CalendarIcon/>
        case 'gantt': return <GanttIcon/>
        case 'resource': return <ResourceIcon/>
        case 'hierarchy': return <HierarchyIcon/>
        case 'cfd': return <CFDIcon/>
        case 'scheduler': return <SchedulerIcon/>
        case 'cashflow': return <CashflowIcon/>
        default: return <div/>
        }
    }

    return (
        <div className='ViewMenu'>
            <Menu>
                <div className='view-list'>
                    {views.map((view: BoardView) => (
                        <Menu.Text
                            key={view.id}
                            id={view.id}
                            name={view.title}
                            icon={iconForViewType(view.fields.viewType)}
                            onClick={handleViewClick}
                        />))}
                </div>
                <BoardPermissionGate permissions={[Permission.ManageBoardProperties]}>
                    <Menu.Separator/>
                </BoardPermissionGate>
                {!props.readonly &&
                <BoardPermissionGate permissions={[Permission.ManageBoardProperties]}>
                    <Menu.Text
                        id='__duplicateView'
                        name={duplicateViewText}
                        icon={<DuplicateIcon/>}
                        onClick={handleDuplicateView}
                    />
                </BoardPermissionGate>
                }
                {!props.readonly && views.length > 1 &&
                <BoardPermissionGate permissions={[Permission.ManageBoardProperties]}>
                    <Menu.Text
                        id='__deleteView'
                        name={deleteViewText}
                        icon={<DeleteIcon/>}
                        onClick={handleDeleteView}
                    />
                </BoardPermissionGate>
                }
                {!props.readonly &&
                <BoardPermissionGate permissions={[Permission.ManageBoardProperties]}>
                    <Menu.SubMenu
                        id='__addView'
                        name={addViewText}
                        icon={<AddIcon/>}
                    >
                        <div className='subMenu'>
                            <Menu.Text
                                id='board'
                                name={boardText}
                                icon={<BoardIcon/>}
                                onClick={handleAddViewBoard}
                            />
                            <Menu.Text
                                id='table'
                                name={tableText}
                                icon={<TableIcon/>}
                                onClick={handleAddViewTable}
                            />
                            <Menu.Text
                                id='gallery'
                                name={galleryText}
                                icon={<GalleryIcon/>}
                                onClick={handleAddViewGallery}
                            />
                            <Menu.Text
                                id='calendar'
                                name='Calendar'
                                icon={<CalendarIcon/>}
                                onClick={handleAddViewCalendar}
                            />
                            <Menu.Text
                                id='gantt'
                                name={intl.formatMessage({id: 'View.Gantt', defaultMessage: 'Timeline'})}
                                icon={<GanttIcon/>}
                                onClick={handleAddViewGantt}
                            />
                            <Menu.Text
                                id='resource'
                                name={intl.formatMessage({id: 'View.Resource', defaultMessage: 'Resource'})}
                                icon={<ResourceIcon/>}
                                onClick={handleAddViewResource}
                            />
                            <Menu.Text
                                id='hierarchy'
                                name={intl.formatMessage({id: 'View.Hierarchy', defaultMessage: 'Hierarchy'})}
                                icon={<HierarchyIcon/>}
                                onClick={handleAddViewHierarchy}
                            />
                            <Menu.Text
                                id='cfd'
                                name={intl.formatMessage({id: 'View.CFD', defaultMessage: 'Cumulative Flow'})}
                                icon={<CFDIcon/>}
                                onClick={handleAddViewCFD}
                            />
                            <Menu.Text
                                id='scheduler'
                                name={intl.formatMessage({id: 'View.Scheduler', defaultMessage: 'Scheduler'})}
                                icon={<SchedulerIcon/>}
                                onClick={handleAddViewScheduler}
                            />
                            <Menu.Text
                                id='cashflow'
                                name={intl.formatMessage({id: 'View.Cashflow', defaultMessage: 'Cashflow'})}
                                icon={<CashflowIcon/>}
                                onClick={handleAddViewCashflow}
                            />
                        </div>
                    </Menu.SubMenu>
                </BoardPermissionGate>
                }
            </Menu>
        </div>
    )
}

export default injectIntl(React.memo(ViewMenu))
