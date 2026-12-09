// Inputs to the signed-out screen are fixture state. A service call fails the test.
exports.getConfig = state => state.entities.general.config;
exports.getLicense = state => state.entities.general.license;
exports.getCurrentUser = () => undefined;
exports.getIsOnboardingFlowEnabled = () => false;
exports.RequestStatus = {SUCCESS: 'success'};
exports.getWasLoggedIn = () => false;
exports.setWasLoggedIn = () => {};
exports.setSessionExpired = () => {};
exports.isDesktopApp = () => false;
exports.isEmbedded = () => false;
exports.login = () => { throw new Error('Empty field unexpectedly reached the login service'); };
