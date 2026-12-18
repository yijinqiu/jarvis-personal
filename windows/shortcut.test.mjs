import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {win32 as path} from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./Shortcut.js', import.meta.url), 'ascii');
const launcher = readFileSync(new URL('./CreateShortcut.cmd', import.meta.url), 'ascii');
const app = source.match(/^var jarvisURL = "([^"]+)";/m)[1];
assert.equal(new URL(app).protocol, 'https:');
assert.equal(new URL(app).pathname, '/jarvis/');
assert.equal(new URL(app).username + new URL(app).password + new URL(app).search + new URL(app).hash, '');
const desktop = 'D:\\Mock User\\Desktop';
const local = 'D:\\Mock User\\Local';
const folder = path.join(local, 'JarvisMacControl');
const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const extracted = 'C:\\Extracted Files\\贾维斯';
const first = path.join(desktop, '贾维斯.lnk');
const second = path.join(desktop, '贾维斯 (2).lnk');
const icon = path.join(folder, 'Jarvis.ico');

// All Windows paths, files, shortcuts and COM objects exist in memory only.
function install({existing = [], absent = '', race = false} = {}) {
  const dirs = new Set([local, desktop, extracted]);
  const files = new Map([[edge, 'edge'], [path.join(extracted, 'Jarvis.ico'), 'icon'], ...existing]);
  files.delete(absent);
  const temp = path.join(folder, 'unit.tmp.lnk');
  const outputs = [];
  let code = 0;
  const shell = {
    ExpandEnvironmentStrings: value => ({'%ProgramFiles(x86)%':'C:\\Program Files (x86)', '%LOCALAPPDATA%': local})[value] || value,
    SpecialFolders: {Item: key => key === 'Desktop' ? desktop : ''},
    CreateShortcut(name) {
      assert.equal(name, temp);
      return {Save() {
        files.set(name, {...this});
        if (race) files.set(first, 'other installer');
      }};
    }
  };
  const fs = {
    BuildPath: path.join, GetParentFolderName: path.dirname,
    FileExists: name => files.has(name), FolderExists: name => dirs.has(name),
    GetTempName: () => 'unit.tmp',
    CreateFolder(name) { assert.equal(name,folder); dirs.add(name); },
    CopyFile(from,to,overwrite) {
      assert.equal(overwrite,false);
      if (!files.has(from) || files.has(to)) throw Error('copy refused');
      files.set(to,files.get(from));
    },
    DeleteFile(name) { assert.equal(name,temp); files.delete(name); }
  };
  const WScript = {
    ScriptFullName: path.join(extracted, 'Shortcut.js'),
    Echo: text => outputs.push(text),
    Quit: value => { code = value; }
  };
  function ActiveXObject(name) {
    if (name === 'WScript.Shell') return shell;
    if (name === 'Scripting.FileSystemObject') return fs;
    throw Error('unexpected COM operation');
  }
  vm.runInNewContext(source, {WScript, ActiveXObject}, {timeout:1000});
  assert.equal(files.has(temp), false);
  return {files, code, outputs};
}

test('双击脚本固定调用随包的 JScript，成功路径无需输入', () => {
  assert.match(launcher, /cscript\.exe" \/\/NoLogo "%~dp0Shortcut\.js"/);
  assert.doesNotMatch(launcher, /set\s+\/p|%\*|%[1-9]/i);
  assert.doesNotMatch(source, /StdIn|WScript\.Arguments|ReadLine|\.Run\(|\.Exec\(|prompt\(/i);
  assert.equal(app, "https://relay.example.com/jarvis/");
  assert.ok(launcher.includes(app), "配置后的命令行提示与快捷方式应指向同一入口");
  assert.deepEqual(source.match(/https?:\/\/[^"]+/g), [app]);
});

test('直接生成 Edge 独立窗口快捷方式，不携带凭据', () => {
  const {files,code} = install();
  assert.equal(code, 0);
  assert.equal(files.get(first).Arguments,'--app='+app);
  assert.equal(files.get(first).TargetPath,edge);
  assert.equal(files.get(first).WorkingDirectory,path.dirname(edge));
  assert.equal(files.get(first).IconLocation,icon+',0');
  assert.equal(files.get(icon),'icon');
});

test('同名快捷方式和原图标均保持不变，自动使用下一个编号', () => {
  const {files,code} = install({existing:[[first,'old'],[second,'old2'],[icon,'custom icon']]});
  assert.equal(code,0);
  assert.equal(files.get(first),'old');
  assert.equal(files.get(second),'old2');
  assert.equal(files.get(icon),'custom icon');
  assert.equal(files.get(path.join(desktop,'贾维斯 (3).lnk')).Arguments,'--app='+app);
});

test('即使创建期间发生重名也拒绝覆盖', () => {
  const {files,code} = install({race:true});
  assert.equal(code,1);
  assert.equal(files.get(first),'other installer');
});

test('缺少 Edge 或未完整解压时不生成无效快捷方式', () => {
  for (const absent of [edge,path.join(extracted,'Jarvis.ico')]) {
    const {files,code} = install({absent});
    assert.equal(code,1);
    assert.equal(files.has(first),false);
    assert.equal(files.has(icon),false);
  }
});
