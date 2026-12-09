const ts = require('typescript');

// Load the exact declarations used by these widgets without booting the global Redux store.
// Every tested React component is transpiled in full from its pinned source file.
const exportsUsed = {
    '/src/utils/constants.tsx': ['ItemStatus'],
    '/src/utils/i18n.tsx': ['isMessageDescriptor', 'formatAsString', 't'],
    '/mattermost-redux/src/utils/helpers.ts': ['isEmail'],
};

module.exports = {
    process(source, filename) {
        const entry = Object.entries(exportsUsed).find(([suffix]) => filename.endsWith(suffix));
        if (entry) {
            const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
            const declarations = ast.statements.filter(node => entry[1].includes(node.name?.text));
            if (declarations.length !== entry[1].length) {
                throw new Error('Missing pinned declaration in ' + filename);
            }
            source = declarations.map(node => node.getText(ast)).join('\n');
            if (filename.endsWith('/utils/constants.tsx')) {
                const keys = ['SIGNIN_CHANGE', 'PASSWORD_CHANGE', 'GET_TERMS_ERROR', 'TERMS_REJECTED', 'SIGNIN_VERIFIED', 'CREATE_LDAP', 'SESSION_EXPIRED'];
                const constants = ast.statements.flatMap(node => node.declarationList?.declarations || [])
                    .find(node => node.name.text === 'Constants');
                const rows = constants.initializer.properties.filter(node => keys.includes(node.name?.text));
                if (rows.length !== keys.length) {
                    throw new Error('Missing pinned login constant.');
                }
                source += '\nexport default {' + rows.map(node => node.getText(ast)).join(',') + '};';
            }
        }
        const {outputText} = ts.transpileModule(source, {
            fileName: filename,
            compilerOptions: {
                target: ts.ScriptTarget.ES2020,
                module: ts.ModuleKind.CommonJS,
                jsx: ts.JsxEmit.React,
                esModuleInterop: true,
                inlineSourceMap: true,
                inlineSources: true,
            },
        });
        return {code: outputText};
    },
};
