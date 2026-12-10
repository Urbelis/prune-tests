import assert from 'node:assert/strict'
import test from 'node:test'
import ts from 'typescript'
import { nativeField } from '../scripts/trace-client-field.mjs'
import { buildSourceIndex } from '../scripts/scan.mjs'

const spec = `import {test, expect} from 'e2e'
test('shows details', async ({screen}) => {
  await screen.getByRole('button', 'Expand').tap()
  await expect(screen.getByRole('textbox', 'Token')).toHaveAttribute('type', 'text')
  await expect(screen.getByRole('button', 'Collapse')).toBeVisible()
})`

const widget = `import React, {useState} from 'react'
import {useIntl} from 'react-intl'
import Control from './Control'
export default function Detail({disabled, ...rest}) {
  const {formatMessage} = useIntl()
  const [expanded, change] = useState(false)
  const toggle = () => change(!expanded)
  return <Control type={expanded && !disabled ? 'text' : 'password'} label="Token"
    adornment={<button type="button" disabled={disabled} onClick={toggle} aria-label={formatMessage({
      id: expanded ? 'detail.close' : 'detail.open', defaultMessage: expanded ? 'Collapse' : 'Expand'
    })} />} {...rest} />
}`

const control = `import React from 'react'
import {formatLabel} from './label'
export default function Control({adornment, label, ...other}) {
  return <div><input aria-label={formatLabel(label)} {...other}/>{adornment}</div>
}`
const helper = 'export function formatLabel(text) { return text }'

function results(source = widget, wrapper = control, formatter = helper) {
  const files = new Map([['detail.spec.ts', spec], ['src/Detail.tsx', source]])
  if (wrapper) files.set('src/Control.tsx', wrapper)
  if (formatter) files.set('src/label.ts', formatter)
  return buildSourceIndex(files).candidates.filter(c => c.evidence?.pattern === 'client-interaction')
}

test('a React toggle traces both the changed control name and the forwarded native field type', () => {
  const rows = results()
  assert.deepEqual(rows.map(r => [r.evidence.assertionLine, r.evidence.trace.path,
    r.evidence.trace.renderPath ?? r.evidence.trace.path]), [
    [4, 'src/Detail.tsx', 'src/Control.tsx'], [5, 'src/Detail.tsx', 'src/Detail.tsx'],
  ])
})

test('only visible slot content and a synchronous local setter support the toggle', () => {
  for (const [source, wrapper, reason] of [
    [widget, '', 'missing slot wrapper'],
    [widget, control.replace('{adornment}</div>', '</div>'), 'wrapper drops the button'],
    [widget, control.replace('{adornment}</div>', '{allowed && adornment}</div>'), 'unresolved gate on the slot'],
    [widget.replace('() => change(!expanded)', 'async () => change(await pickState())'), control, 'server selects the state'],
    [widget.replace('onClick={toggle}', 'onClick={() => undefined}'), control, 'unconnected handler'],
    [widget.replace('disabled={disabled}', 'disabled={true}'), control, 'disabled action button'],
    [widget.replace('{...rest}', '{...fetchProps()}'), control, 'unknown slot override'],
  ]) assert.deepEqual(results(source, wrapper), [], reason)
})

test('the type assertion requires the same resolved native field and a changing attribute', () => {
  for (const [source, wrapper, formatter, reason] of [
    [widget, control, '', 'missing name helper'],
    [widget, control, "export function formatLabel() {return 'A different field'}", 'helper changes the name'],
    [widget, control.replace('{...other}', 'type="search"'), helper, 'wrapper drops the type'],
    [widget.replace("expanded && !disabled ? 'text' : 'password'", "'text'"), control, helper, 'unchanged type'],
  ]) assert.deepEqual(results(source, wrapper, formatter).map(r => r.evidence.assertionLine), [5], reason)
  assert.deepEqual(results(widget.replace("expanded ? 'detail.close' : 'detail.open'", "'detail.open'"))
    .map(r => r.evidence.assertionLine), [4], 'a single translated message ID cannot establish a changed accessible name')
})

test('a native field must match the browser role and permit the proposed edit', () => {
  const selector = {kind: 'getByRole', role: 'textbox', label: 'Token'}
  function field(attrs) {
    const source = ts.createSourceFile('widget.tsx', '<input aria-label="Token" ' + attrs + ' />', ts.ScriptTarget.Latest, true)
    return nativeField(source.statements[0].expression, source, selector, () => undefined)
  }
  assert.equal(field('type="text"').editable, true)
  for (const attrs of ['role="switch"', 'type="password"', 'inert', 'aria-hidden="true"', 'hidden'])
    assert.equal(field(attrs), undefined, attrs)
  for (const attrs of ['disabled', 'readOnly', 'aria-readonly="true"', 'aria-disabled="true"', 'value="fixed"'])
    assert.notEqual(field(attrs)?.editable, true, attrs)
  for (const wrapped of [control.replace('<div>', '<div aria-hidden="true">'), control.replace('<div>', '<fieldset disabled>').replace('</div>', '</fieldset>')])
    assert.deepEqual(results(widget, wrapped), [])
})

test('a React name toggle keeps browser coverage for form submission', () => {
  const ui = `import {useState} from 'react'
    export default function Toggle() {
      const [show, setShow] = useState(false)
      return <form action="/save"><button type="button" onClick={() => setShow(!show)} aria-label={show ? "Collapse" : "Expand"} /></form>
    }`
  assert.deepEqual(results(ui).map(r => r.evidence.assertionLine), [5])
  for (const attr of ['', 'form="external"', 'type="submit"'])
    assert.deepEqual(results(ui.replace('type="button"', attr)), [])
})

test('the submit ref must reach an initially empty native field', async () => {
  const {emptyNativeRef} = await import('../scripts/trace-client-field.mjs')
  const src = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const caller = src('Form.tsx', "import Field from './Field'; const field = <Field ref={inputRef} />")
  const call = caller.statements[1].declarationList.declarations[0].initializer
  const wrapper = `import React from 'react'
    export default React.forwardRef((props, ref) => <input ref={ref} {...props} />)`
  const inspect = text => emptyNativeRef(call, caller, () => src('Field.tsx', text))
  assert.equal(inspect(wrapper).path, 'Field.tsx')
  for (const changed of [
    wrapper.replace('ref={ref}', 'ref={localRef}'), wrapper.replace('ref={ref}', ''),
    wrapper.replace('{...props}', 'defaultValue="already set"'), wrapper.replace('{...props}', 'required'),
    wrapper.replace('{...props}', 'value={fromService}'), wrapper.replace('React.forwardRef', 'aCustomWrapper'),
  ]) assert.equal(inspect(changed), undefined)
})
