import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSourceIndex } from '../scripts/scan.mjs'

const spec = `import {test, expect} from 'e2e'
test('the form shows the missing name', async ({screen}) => {
  await screen.getByRole('button', 'Enroll').tap()
  await expect(screen.getByText('Enter a name')).toBeVisible()
})`
const form = `import {useState} from 'react'
import Submit from './Submit'
import Notice from './Notice'
export default function Enrolment() {
  const [name, setName] = useState('')
  const [notice, setNotice] = useState(null)
  const send = async () => { await api.enroll(name) }
  const submit = e => {
    e.preventDefault()
    if (!name) {
      setNotice({body: 'Enter a name'})
      return
    }
    send()
  }
  return <main><form onSubmit={submit}>
    <input value={name} onChange={e => setName(e.target.value)}/>
    <Submit label="Enroll" onClick={submit}/>
  </form>{notice && <Notice message={notice.body}/>}</main>
}`
const button = `export default function Submit({label, ...props}) {
  return <button type="submit" {...props}><span>{label}</span></button>
}`
const notice = `export default function Notice({message}) {
  return <div>{message && <strong>{message}</strong>}</div>
}`
const files = {'enrol.spec.ts': spec, 'Form.tsx': form, 'Submit.tsx': button, 'Notice.tsx': notice}

function trace(overrides = {}) {
  const index = buildSourceIndex(new Map(Object.entries({...files, ...overrides})))
  assert.deepEqual(index.diagnostics, [])
  return index.candidates.filter(c => c.kind === 'layer-review').map(c => c.evidence.trace)
}

test('a submitted component renders its locally selected warning through imported controls', () => {
  const [proof] = trace()
  assert.equal(proof?.ruleLine, 10)
  assert.equal(proof.renderPath, 'Notice.tsx')
  assert.equal(proof.nativeControl.path, 'Submit.tsx')
  assert.equal(proof.fixture.empty, 'name')

  for (const [file, changed] of [
    ['Form.tsx', form.replace('if (!name)', 'if (!reply.accepted)')],
    ['Form.tsx', form.replace("body: 'Enter a name'", 'body: reply.message')],
    ['Form.tsx', form.replace('e.preventDefault()', '')],
    ['Form.tsx', form.replace('if (!name)', 'send(); if (!name)')],
    ['Form.tsx', form.replace('if (!name)', 'api.enroll(name); if (!name)')],
    ['Form.tsx', form.replace('if (!name)', 'if (true) return; if (!name)')],
    ['Form.tsx', form.replace('<Submit label=', '<button>Enroll</button><Submit label=')],
    ['Form.tsx', form.replace("setNotice({body: 'Enter a name'})", "setNotice({body: 'Enter a name'}); setNotice(null)")],
    ['Form.tsx', form.replace('onSubmit={submit}', 'onSubmit={send}')],
    ['Form.tsx', form.replace('message={notice.body}', 'message={notice.title}')],
    ['Submit.tsx', button.replace('{...props}', '{...props} onClick={unrelated}')],
    ['Submit.tsx', button.replace('{label}', 'Apply')],
    ['Notice.tsx', notice.replace('<strong>{message}</strong>', '<strong hidden>{message}</strong>')],
    ['Notice.tsx', notice.replace('{message}</strong>', 'Something else</strong>')],
  ]) {
    assert.deepEqual(trace({[file]: changed}), [], changed)
  }
})
