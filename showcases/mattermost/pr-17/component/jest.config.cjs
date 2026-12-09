const path = require('node:path');
const src = path.join(process.env.MM_COMPONENT_SOURCE || path.join(__dirname, 'source'), 'webapp/channels/src');

module.exports = {
    testEnvironment: 'jsdom',
    testMatch: ['<rootDir>/tests/**/*.test.tsx'],
    setupFilesAfterEnv: ['@testing-library/jest-dom'],
    transform: {'^.+\\.tsx?$': '<rootDir>/transform.cjs'},
    moduleNameMapper: {
        '^i18n/en.json$': src + '/i18n/en.json',
        '^(mattermost-redux/(actions/users|client|constants|selectors/entities/(general|preferences|teams|users))|actions/(global_actions|team_actions|views/login)|stores/local_storage_store|utils/(desktop_api|embed|notifications|user_agent|utils))$': '<rootDir>/fixtures/store.cjs',
        '^(components/(desktop_auth_token|external_link|external_login_button/external_login_button|header_footer_route/content_layouts/column|loading_screen|markdown|widgets/icons/(entra_id_icon|lock_icon|login_gitlab_icon|login_google_icon|login_openid_icon))|\\./login_mfa)$': '<rootDir>/unused-decoration.cjs',
        '^components/with_tooltip$': '<rootDir>/unused-decoration.cjs',
        '^@mattermost/compass-icons/components$': '<rootDir>/fixtures/decoration.cjs',
        '^components/(.*)$': src + '/components/$1',
        '^utils/(.*)$': src + '/utils/$1',
        '^mattermost-redux/(.*)$': src + '/packages/mattermost-redux/src/$1',
        '\\.scss$': '<rootDir>/empty-styles.cjs',
    },
};
