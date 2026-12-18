#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
mkdir -p build/check-watch build/swift-cache
swiftc -frontend -parse apple/Watch/*.swift
swiftc -swift-version 5 -module-cache-path build/swift-cache -warnings-as-errors \
  apple/Jarvis/PrivateOrigin.swift apple/Watch/WatchClient.swift apple/Watch/WatchIntents.swift \
  apple/Tests/WatchTests.swift -o build/check-watch/WatchTests
build/check-watch/WatchTests
build/check-watch/WatchTests --proof | node --input-type=module -e '
import assert from "node:assert/strict"
import {createHash,createPublicKey,verify} from "node:crypto"
import {readFileSync} from "node:fs"
const data=JSON.parse(readFileSync(0,"utf8"))
const key=createPublicKey({key:data.key,format:"jwk"})
const fingerprint=createHash("sha256").update(key.export({type:"spki",format:"der"}))
  .digest("hex").slice(0,12).toUpperCase().match(/.{4}/g).join(" ")
assert.equal(data.fingerprint,fingerprint)
assert.ok(verify("sha256",Buffer.from("jarvis-v1:watch-test:challenge-test"),
  {key,dsaEncoding:"ieee-p1363"},Buffer.from(data.signature,"base64url")))
console.log("Swift → Node fingerprint and signature passed")
'
plutil -lint apple/Jarvis.xcodeproj/project.pbxproj apple/Watch/Push.entitlements
