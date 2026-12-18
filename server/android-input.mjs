// The helper runs a one-shot instrumentation against its own empty package.
// No IME, network, clipboard, persistent accessibility service, or broadcast.
export async function inputText(text,runAdb){
  if(typeof text!=='string'||!text.trim()||!/^[-.\p{Script=Han}a-zA-Z0-9 ]{1,100}$/u.test(text))throw Error('请输入 1 到 100 个中文、字母、数字、空格、点或短横线。')
  if(/^[a-zA-Z0-9 .-]+$/.test(text)){
    await runAdb(['shell','input','text',text.replaceAll(' ','%s')])
    return
  }
  // Base64url is a single, non-interpreted argument even in adb shell.
  const value=Buffer.from(text).toString('base64url')
  const result=String(await runAdb(['shell','am','instrument','-w','-e','content',value,'local.jarvis.phone/.Type']))
  if(!/JARVIS_INPUT=ok\b/.test(result))throw Error('请先点选普通文本框。中文输入需要安卓端的贾维斯输入组件，不支持密码框。')
}
