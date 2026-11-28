// @vitest-environment jsdom
//
// Pins the local-only boundary of the AI connection row (`local-only-ai`): a typed remote host
// is refused with the local-address hint and never committed, while a loopback host lands as
// the person types. The request-time guard is pinned separately in lib/ai/ai.test.ts.
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '~/components/ui/tooltip'
import { m } from '~/paraglide/messages.js'
import { LocalEndpointRow } from './ai'

afterEach(cleanup)

function renderRow(onCommit = vi.fn()) {
	render(
		<TooltipProvider>
			<LocalEndpointRow
				label={m.baseUrl()}
				hint={m.infoBaseUrl()}
				description={m.baseUrlExplanation()}
				value="http://localhost:11434/v1"
				onCommit={onCommit}
			/>
		</TooltipProvider>,
	)
	return { onCommit, input: screen.getByRole('textbox') as HTMLInputElement }
}

describe('the AI connection refuses a remote endpoint', () => {
	it('keeps the typed remote host visible, explains the refusal and never commits it', async () => {
		const user = userEvent.setup()
		const { onCommit, input } = renderRow()

		await user.clear(input)
		await user.type(input, 'https://api.example.com/v1')

		expect(input.value).toBe('https://api.example.com/v1')
		expect(screen.getByText(m.localEndpointRequired())).toBeDefined()
		expect(onCommit).not.toHaveBeenCalled()
	})

	it('commits a loopback host as it is typed', async () => {
		const user = userEvent.setup()
		const { onCommit, input } = renderRow()

		await user.clear(input)
		await user.type(input, 'http://127.0.0.1:8080/v1')

		expect(screen.queryByText(m.localEndpointRequired())).toBeNull()
		expect(onCommit).toHaveBeenLastCalledWith('http://127.0.0.1:8080/v1')
	})
})
