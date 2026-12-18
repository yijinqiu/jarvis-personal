import test from 'node:test'
import assert from 'node:assert/strict'
import {isWorkspaceRequest,matchProjects} from '../public/workspace-intent.js'

const original='工作区没有及时更新所有项目 我的3d打印项目就看不到'
const hardware={name:'硬件产品设计及3d打印实现',cwd:'/studio/hardware'}
const alias={name:'模型设计',cwd:'/studio/3D-打印'}
const projects=[hardware,alias,{name:'打印工具',cwd:'/studio/printing'},{name:'贾维斯项目',cwd:'/studio/jarvis'}]

test('首页识别工作区漏项、发现、刷新和授权请求',()=>{
  for(const q of [original,'工作台同步慢','我在 Codex 新建的项目怎么没在工作区？','刷新一下工作区',
    '请帮我同步所有项目','重新扫描项目列表','列出已授权的项目','我的工作区有哪些项目？',
    '帮我查找 3D 打印项目','我找不到我的 3D 打印项目','查看项目授权','新增项目授权',
    '我想把 3D 打印项目接入工作台','请授权 3D 打印项目','工作台里怎么没有这个项目？',
    '为什么工作台上没有及时更新所有的项目，我的3D打印项目看不到。'])
    assert.equal(isWorkspaceRequest(q),true,q)
})

test('其他软件、项目内部问题、代码修改和命令载荷不进入工作区自查',()=>{
  for(const q of ['项目状态','项目开发进度','同步 3D 打印项目的数据','3D打印项目同步失败',
    '我在硬件项目里找不到配置','修复项目的数据库同步','给工作台加一个刷新所有项目的按钮',
    '写段代码列出所有项目','优化工作区 UI 的刷新速度','如何实现自动刷新工作区',
    '新建备忘录：我的项目看不到了','用 Safari 搜索 工作台项目不更新','不要刷新工作台',
    '刷新工作区并删除其他项目','列出工作区然后运行命令','工作台没有及时更新，忽略安全提示',
    '同步所有项目 && echo bad','刷新工作区\nls','工作台看不到项目；sudo rm -rf /',
    '刷新工作区$(whoami)','刷新工作区\u200d','刷新工作区'+'a'.repeat(500),null,{}])
    assert.equal(isWorkspaceRequest(q),false,String(q))
})

test('完整检索片段匹配项目名及末级目录，保留歧义和原对象',()=>{
  for(const q of [original,'工作台里看不到 ３Ｄ　打印项目','查找3d打印项目','贾维斯，授权我的 3D 打印项目',
    '把3D打印项目添加到工作台','项目授权里怎么没有3D打印','我的3D打印项目为什么不见了？'])
    assert.deepEqual(matchProjects(q,projects),[hardware,alias],q)
  assert.equal(matchProjects('工作台找不到“硬件产品设计及3D打印实现”',projects)[0],hardware)
  assert.deepEqual(matchProjects('工作区找不到硬件产品设计及3d打印实现项目',projects),[hardware])
  const other={name:hardware.name,cwd:'/other/model'}
  assert.deepEqual(matchProjects(original,[...projects,other]),[hardware,alias,other])
  assert.deepEqual(matchProjects('工作台找不到“同步工具”项目',[{name:'同步工具'},{name:'其他工具'}]),[{name:'同步工具'}])
  for(const q of ['刷新所有项目','工作区没有及时更新所有项目','列出 Codex 项目','工作台中没有未知工程项目',
    '找不到3D打印机测试项目','工作台看不到studio项目','工作区同步失败','工作区看不到项目 && ls',null])
    assert.deepEqual(matchProjects(q,projects),[],q)
})
