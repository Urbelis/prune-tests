// Banners include decorative icons. The real AlertBanner renders the message under test.
module.exports = Object.fromEntries(
    ['AlertOutlineIcon', 'CheckIcon', 'CloseIcon', 'InformationOutlineIcon', 'CloseCircleIcon'].map(name => [name, () => null])
);
