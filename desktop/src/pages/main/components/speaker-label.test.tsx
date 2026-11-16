// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { m } from '~/paraglide/messages.js'
import { SpeakerLabel } from './speaker-label'

const noop = () => {}

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false
	Element.prototype.releasePointerCapture ??= () => {}
	Element.prototype.setPointerCapture ??= () => {}
	Element.prototype.scrollIntoView ??= () => {}
})
const label = () => m.speakerPrefix()

function renderLabel(props: { speaker?: number; speakerSet?: number[]; editable?: boolean; onOpenSpeakers?: () => void }) {
	return render(
		<SpeakerLabel
			speaker={props.speaker}
			speakerSet={props.speakerSet}
			speakers={[1, 2]}
			editable={props.editable ?? false}
			onRename={noop}
			onAssign={noop}
			onOpenSpeakers={props.onOpenSpeakers}
		/>,
	)
}

afterEach(cleanup)

describe('speaker labels', () => {
	it('shows a single-speaker line exactly as before', () => {
		const { container, queryByTitle } = renderLabel({ speaker: 1, speakerSet: [1] })

		expect(container.textContent).toBe(`${label()} 1`)
		expect(container.textContent).not.toContain('?')
		expect(queryByTitle(m.speakerUncertain())).toBeNull()
	})

	it('marks a boundary line with the union and an uncertainty note', () => {
		const { container, getByTitle } = renderLabel({ speaker: 1, speakerSet: [1, 2] })

		expect(container.textContent).toBe(`${label()} 1 / ${label()} 2?`)
		expect(getByTitle(m.speakerUncertain())).toBeTruthy()
	})

	it('opens the speakers panel from the chip', async () => {
		const onOpenSpeakers = vi.fn()
		renderLabel({ speaker: 1, editable: true, onOpenSpeakers })
		await userEvent.click(screen.getByTitle(m.renameSpeaker()))
		await userEvent.click(screen.getByRole('button', { name: m.speakerOpenList() }))
		expect(onOpenSpeakers).toHaveBeenCalledTimes(1)
	})

	it('keeps the same union on an editable transcript', () => {
		const { container, getByTitle } = renderLabel({ speaker: 1, speakerSet: [1, 2], editable: true })

		expect(container.textContent).toBe(`${label()} 1 / ${label()} 2?`)
		expect(getByTitle(m.speakerUncertain())).toBeTruthy()
	})
})
