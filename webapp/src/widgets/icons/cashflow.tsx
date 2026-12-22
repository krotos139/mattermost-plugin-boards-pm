// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react'

import './calendar.scss'

// Glyph for the Cashflow view: a month grid with a label column and
// amount bars of different heights in the month cells.
export default function CashflowIcon(): JSX.Element {
    return (
        <svg
            width='24'
            height='24'
            viewBox='0 0 24 24'
            fill='none'
            stroke='currentColor'
            strokeWidth='1.4'
            strokeLinecap='round'
            strokeLinejoin='round'
            xmlns='http://www.w3.org/2000/svg'
            className='CashflowIcon Icon'
        >
            <rect
                x='3'
                y='4'
                width='18'
                height='16'
                rx='2'
            />
            <path d='M3 8.5 H21'/>
            <path d='M8 4 V20'/>
            <rect
                x='10'
                y='12'
                width='2.4'
                height='6'
                rx='0.5'
                fill='currentColor'
                opacity='0.55'
                stroke='none'
            />
            <rect
                x='13.8'
                y='14.5'
                width='2.4'
                height='3.5'
                rx='0.5'
                fill='currentColor'
                opacity='0.55'
                stroke='none'
            />
            <rect
                x='17.6'
                y='10.5'
                width='2.4'
                height='7.5'
                rx='0.5'
                fill='currentColor'
                opacity='0.55'
                stroke='none'
            />
        </svg>
    )
}
