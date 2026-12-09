import React from 'react';
import {IntlProvider} from 'react-intl';
import {MemoryRouter} from 'react-router-dom';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import PasswordResetSendLink from 'components/password_reset_send_link/password_reset_send_link';
import messages from 'i18n/en.json';

function renderRecovery() {
    const sendPasswordResetEmail = jest.fn();
    render(
        <IntlProvider locale='en' messages={messages}>
            <MemoryRouter>
                <PasswordResetSendLink actions={{sendPasswordResetEmail}}/>
            </MemoryRouter>
        </IntlProvider>,
    );
    return sendPasswordResetEmail;
}

test('the recovery form displays an editable Email field', async () => {
    const user = userEvent.setup();
    renderRecovery();

    const email = screen.getByRole<HTMLInputElement>('textbox', {name: 'Email'});
    await user.type(email, 'member@example.test');

    expect(email.value).toBe('member@example.test');
});

test('submitting an empty email shows the warning before requesting a reset', async () => {
    const user = userEvent.setup();
    const sendPasswordResetEmail = renderRecovery();
    const warning = 'Please enter a valid email address.';
    expect(screen.queryByText(warning)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', {name: 'Reset my password'}));

    expect(screen.getByText(warning)).toBeVisible();
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();
});
