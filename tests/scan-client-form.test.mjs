import assert from 'node:assert/strict'
import test from 'node:test'
import ts from 'typescript'
import { traceClassForm } from '../scripts/trace-client-form.mjs'

const source = `import React from 'react'
class InviteForm extends React.Component {
  field = React.createRef()
  state = {message: null}
  send = async (e) => {
    e.preventDefault()
    const value = this.field.current.value.trim()
    if (!value || !valid(value)) {
      this.setState({message: 'Enter an address'})
      return
    }
    await this.props.invite(value)
  }
  render() {
    return <div><h2>Invitations</h2><form onSubmit={this.send}>
      <input type="email" aria-label="Address" ref={this.field} />
      <button type="submit">Invite</button>{this.state.message}
    </form></div>
  }
}`
const role = (role, label) => ({kind: 'getByRole', role, label})
const click = {action: 'click', control: role('button', 'Invite'),
  observation: {kind: 'getByText', label: 'Enter an address', matcher: 'toBeVisible'}}
const inspect = {action: 'inspect', pageHeading: role('heading', 'Invitations'),
  control: role('textbox', 'Address'), observation: {...role('textbox', 'Address'), matcher: 'toBeEditable'}}
const trace = (text, interaction) => traceClassForm(
  ts.createSourceFile('Invite.tsx', text, ts.ScriptTarget.Latest, true), interaction, () => undefined)

test('a submitted class form chooses and renders a message before calling a service', () => {
  const found = trace(source, click)
  assert.equal(found.ruleLine, 8)
  assert.equal(found.renderLine, 17)
  for (const changed of [
    source.replace('if (!value', 'await this.props.load(); if (!value'),
    source.replace('!value || !valid(value)', 'this.props.reply.invalid'),
    source.replace('return\n', 'await this.props.invite(value); return\n'),
    source.replace('this.state.message}', 'this.props.serviceMessage}'),
    source.replace('onSubmit={this.send}', 'onSubmit={this.props.send}'),
    source.replace('ref={this.field}', 'ref={this.otherField}'),
    source.replace('<button type', '<button disabled type'),
    source.replace('<button type', '<button role="link" type'),
    source.replace('<div><h2>', '<div inert><h2>'),
    source.replace('<form onSubmit', '<form aria-hidden="true" onSubmit'),
    source.replace('React.createRef()', 'store.createRef()'),
    source.replace('send = async (e) =>', 'async send(e)'),
    source.replace('e.preventDefault()', '').replace('<form onSubmit', '<form method="post" action="/invite" onSubmit'),
    source.replace('<button type', '<input required/><button type'),
    source.replace('<button type="submit">Invite</button>', '<div onClick={e => e.preventDefault()}><button type="submit">Invite</button></div>'),
    source.replace('  render() {', '  componentDidMount() { this.field.current.value = this.props.saved }\n  render() {'),
    source.replace('<form onSubmit', '<form hidden onSubmit'),
  ]) assert.equal(trace(changed, click), undefined)
})

test('an editable field belongs to its rendered form and the observed page heading', () => {
  assert.equal(trace(source, inspect).controlLine, 16)
  for (const attr of ['readOnly', 'disabled={this.props.loading}', 'value={this.props.value}', '{...this.props}']) {
    assert.equal(trace(source.replace('<input type', '<input ' + attr + ' type'), inspect), undefined)
  }
  assert.equal(trace(source.replace('<h2>Invitations', '<h2>Settings'), inspect), undefined)
  assert.equal(trace(source.replace('<input type', '<UnknownField type'), inspect), undefined)
})
