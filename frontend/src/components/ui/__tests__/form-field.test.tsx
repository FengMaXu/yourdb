import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FormField } from '../form-field';

describe('FormField', () => {
    it('auto-generates stable IDs, wires htmlFor, and exposes required + decorative asterisk', () => {
        render(<FormField label="Server Name" required placeholder="my-server" />);

        const input = screen.getByLabelText(/Server Name/);
        expect(input.tagName).toBe('INPUT');
        expect(input.id).toBeTruthy();
        expect(input).toHaveAttribute('required');
        expect(input).toHaveAttribute('aria-required', 'true');
        expect(input).not.toHaveAttribute('aria-invalid');

        const asterisk = screen.getByText('*');
        expect(asterisk).toHaveAttribute('aria-hidden', 'true');
    });

    it('links help text and error message via aria-describedby and sets aria-invalid on error', () => {
        render(
            <FormField
                id="mcp-args"
                label="Arguments"
                help="Pass a JSON string array."
                error="Arguments must be a valid JSON array."
            />,
        );

        const input = screen.getByLabelText('Arguments');
        expect(input).toHaveAttribute('id', 'mcp-args');
        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(input).toHaveAttribute('aria-describedby', 'mcp-args-error mcp-args-help');
        expect(screen.getByText('Arguments must be a valid JSON array.')).toHaveAttribute('id', 'mcp-args-error');
        expect(screen.getByText('Pass a JSON string array.')).toHaveAttribute('id', 'mcp-args-help');
    });

    it('renders Textarea when multiline is true and preserves ARIA attributes', () => {
        render(
            <FormField
                id="mcp-env"
                label="Environment"
                multiline
                required
                help="JSON key-value pairs"
                error="Invalid JSON object"
                rows={3}
            />,
        );

        const textarea = screen.getByLabelText(/Environment/);
        expect(textarea.tagName).toBe('TEXTAREA');
        expect(textarea).toHaveAttribute('required');
        expect(textarea).toHaveAttribute('aria-required', 'true');
        expect(textarea).toHaveAttribute('aria-invalid', 'true');
        expect(textarea).toHaveAttribute('aria-describedby', 'mcp-env-error mcp-env-help');
    });
});
