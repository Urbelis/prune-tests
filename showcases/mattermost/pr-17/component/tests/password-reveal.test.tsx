import React from 'react';
import {IntlProvider} from 'react-intl';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import messages from 'i18n/en.json';
import PasswordInput from 'components/widgets/inputs/password_input/password_input';

test('Show password reveals the field and names the control Hide password', async () => {
    const user = userEvent.setup();
    render(
        <IntlProvider locale='en' messages={messages}>
            <PasswordInput value='' onChange={() => {}}/>
        </IntlProvider>,
    );

    const password = screen.getByLabelText('Password', {selector: 'input'});
    await user.click(screen.getByRole('button', {name: 'Show password'}));

    expect(password.getAttribute('type')).toBe('text');
    expect(screen.getByRole('button', {name: 'Hide password'})).toBeVisible();
});
