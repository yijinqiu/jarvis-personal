import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import {mkdtempSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {quantAlerts} from '../server/quant-alerts.mjs'

test('only signed, timely simulations; no replay on restart',async()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const calls=[], state=mkdtempSync(join(tmpdir(),'test-quant-'))
  const device={webAlerts:{}}
  const make=()=>quantAlerts(state,{state:{devices:[device]}},{
    eligible:()=>true, online:()=>true, deliver:async(d,x)=>{calls.push(x);return 'sent'}
  },publicKey)
  const raw=Buffer.from(JSON.stringify({id:'a'.repeat(64),at:Math.floor(Date.now()/1000),side:'buy'}))
  const sig=sign('sha256',raw,privateKey).toString('base64')
  const accept=make()
  assert.equal(await accept(raw,'invalid'),false)
  assert.equal(await accept(raw,sig),true)
  assert.equal(await make()(raw,sig),true)
  assert.deepEqual(calls,['paper-buy'])
})


test('a fresh installation accepts no simulation signer until configured locally',async()=>{
  const state=mkdtempSync(join(tmpdir(),'quant-key-'))
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const raw=Buffer.from(JSON.stringify({id:'b'.repeat(64),at:Math.floor(Date.now()/1000),side:'sell'}))
  const sig=sign('sha256',raw,privateKey).toString('base64')
  const make=()=>quantAlerts(state,{state:{devices:[{webAlerts:{}}]}},{
    eligible:()=>true,online:()=>true,deliver:async()=>'sent'
  })
  assert.equal(await make()(raw,sig),false)
  const file=join(state,'quant-signer.pub')
  writeFileSync(file,'invalid')
  assert.equal(await make()(raw,sig),false)
  writeFileSync(file,publicKey.export({format:'pem',type:'spki'}))
  assert.equal(await make()(raw,sig),true)
})
