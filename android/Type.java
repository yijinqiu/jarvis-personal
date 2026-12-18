package local.jarvis.phone;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import android.view.accessibility.AccessibilityNodeInfo;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Pattern;

/** A single explicit operation. No service, input method, storage, or network. */
public final class Type extends Instrumentation {
    private String value, task, pkg;
    private UiAutomation ui;
    private static final List<String> STORES = Arrays.asList("com.taobao.taobao","me.ele");
    private static final String MIHOME = "com.xiaomi.smarthome";
    private static final Pattern PRIVATE = Pattern.compile("提交订单|提交支付|确认付款|确认支付|收银台|立即支付|付款码|密码|验证码|登录|身份验证|人脸识别|同意并继续|同意并使用|隐私政策和用户协议|sign in|log in|password|checkout",Pattern.CASE_INSENSITIVE);
    private static final Pattern SEARCH = Pattern.compile("搜索|搜一下|搜一搜|搜索商品|搜索商家|搜索店铺|搜索美食|搜索商品或店铺|搜索商家或商品");
    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        String data = args == null ? "" : args.getString("content", "");
        if (data.length() > 800 || !data.matches("[A-Za-z0-9_-]+")) {
            finish(0, new Bundle());
            return;
        }
        value = new String(Base64.decode(data, Base64.URL_SAFE), StandardCharsets.UTF_8);
        task = args.getString("task","type");
        pkg = args.getString("pkg","");
        start();
    }
    private boolean put(AccessibilityNodeInfo field) {
        if (field == null || !field.refresh() || !field.isEnabled() || !field.isEditable()
                || field.isPassword() || !field.isVisibleToUser() || value.length()>200 || value.isEmpty()) return false;
        if("search".equals(task)&&(!same(field)||!searchField(field)))return false;
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
        return field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
    }
    private static String clean(CharSequence v) { return v==null ? "" : v.toString().trim(); }
    private static String label(AccessibilityNodeInfo n) {
        String text = clean(n.getText());
        return text.isEmpty() ? clean(n.getContentDescription()) : text;
    }
    private boolean same(AccessibilityNodeInfo n) { return n!=null && pkg.equals(clean(n.getPackageName())); }
    // Never act on coordinates or previous screens. Treat ambiguous or truncated pages as unavailable.
    private List<AccessibilityNodeInfo> page(){
        AccessibilityNodeInfo root = ui.getRootInActiveWindow();
        if(!same(root))return null;
        List<AccessibilityNodeInfo> visible = new ArrayList<>();
        ArrayDeque<AccessibilityNodeInfo> todo = new ArrayDeque<>();
        todo.add(root);
        for(int count=0; !todo.isEmpty(); count++){
            if(count>=500)return null;
            AccessibilityNodeInfo n=todo.remove();
            if(!same(n))continue;
            if(n.isVisibleToUser()){
                // Do not retrieve the contents of credential or unrelated text fields.
                if(n.isPassword() || (n.isEditable() && !(STORES.contains(pkg)&&searchField(n))))return null;
                if(!n.isEditable() && (PRIVATE.matcher(label(n)).find()
                        || PRIVATE.matcher(clean(n.getContentDescription())).find()))return null;
                if(n.isEnabled())visible.add(n);
            }
            for(int i=0;i<n.getChildCount();i++){
                AccessibilityNodeInfo child=n.getChild(i);
                if(child!=null)todo.add(child);
            }
        }
        return visible;
    }
    private boolean searchField(AccessibilityNodeInfo n){
        String id=clean(n.getViewIdResourceName()).toLowerCase(java.util.Locale.ROOT);
        return n.isEditable() && !n.isPassword() && (id.contains("search") ||
                clean(n.getHintText()).contains("搜索") || clean(n.getContentDescription()).contains("搜索"));
    }
    private String search(){
        if(!STORES.contains(pkg))return "unavailable";
        boolean opened=false;
        for(int step=0;step<2;step++){
            List<AccessibilityNodeInfo> nodes=page();
            if(nodes==null)break;
            AccessibilityNodeInfo field=null,button=null;
            int fields=0,buttons=0;
            for(AccessibilityNodeInfo n:nodes){
                if(searchField(n)){field=n;fields++;}
                if(!n.isEditable()&&n.isClickable()&&SEARCH.matcher(label(n)).matches()){button=n;buttons++;}
            }
            if(fields==1&&field.refresh()&&same(field)&&searchField(field)&&put(field)){
                SystemClock.sleep(350);
                nodes=page();
                if(nodes==null)return "typed";
                int matching=0;buttons=0;
                for(AccessibilityNodeInfo n:nodes){
                    if(searchField(n)&&value.equals(clean(n.getText())))matching++;
                    if(!n.isEditable()&&n.isClickable()&&"搜索".equals(label(n))){button=n;buttons++;}
                }
                if(matching==1&&buttons==1&&fresh(button)&&button.isClickable()&&"搜索".equals(label(button))
                        &&button.performAction(AccessibilityNodeInfo.ACTION_CLICK))return "ok";
                return "typed";
            }
            if(opened||fields>0||buttons!=1||!fresh(button)||!button.isClickable()||!SEARCH.matcher(label(button)).matches())break;
            if(!button.performAction(AccessibilityNodeInfo.ACTION_CLICK))break;
            opened=true;
            SystemClock.sleep(850);
        }
        return opened?"opened":"unavailable";
    }
    private String cart(){
        if(!STORES.contains(pkg)||!"加入购物车".equals(value))return "unavailable";
        List<AccessibilityNodeInfo> nodes=page();
        if(nodes==null)return "unavailable";
        AccessibilityNodeInfo button=null;
        for(AccessibilityNodeInfo n:nodes){
            if(n.isEditable()||!n.isClickable()||!value.equals(label(n)))continue;
            if(button!=null)return "unavailable";
            button=n;
        }
        if(!fresh(button)||!button.isClickable()
                ||!value.equals(label(button)))return "unavailable";
        return button.performAction(AccessibilityNodeInfo.ACTION_CLICK)?"ok":"unknown";
    }
    // Only use a single visible device by its complete name. Refuse groups,
    // repeated names, disabled controls, editable fields and stale views.
    private boolean fresh(AccessibilityNodeInfo n) {
        return n!=null && n.refresh() && same(n) && n.isVisibleToUser() && n.isEnabled()
                && !n.isEditable() && !n.isPassword();
    }
    private AccessibilityNodeInfo namedDevice(){
        List<AccessibilityNodeInfo> nodes=page();
        if(nodes==null)return null;
        AccessibilityNodeInfo match=null;
        for(AccessibilityNodeInfo n:nodes){
            if(!value.equals(label(n)))continue;
            if(match!=null)return null;
            match=n;
        }
        return fresh(match)&&value.equals(label(match))?match:null;
    }
    private boolean power(AccessibilityNodeInfo n){
        String id=clean(n.getViewIdResourceName()).toLowerCase(java.util.Locale.ROOT);
        return n.isCheckable() && n.isClickable() &&
                (clean(n.getClassName()).matches(".*(?:Switch|ToggleButton)$") || id.contains("power") || id.contains("switch"));
    }
    private AccessibilityNodeInfo namedToggle(){
        AccessibilityNodeInfo name=namedDevice();
        if(name==null)return null;
        if(power(name))return name;
        // A device card may have a separate, unnamed switch. Only accept a
        // direct sibling in a small card with no other controls or device names.
        AccessibilityNodeInfo card=name.getParent(),control=null;
        if(!fresh(card)||card.isCheckable()||card.getChildCount()>6)return null;
        for(int i=0;i<card.getChildCount();i++){
            AccessibilityNodeInfo n=card.getChild(i);
            if(!fresh(n))return null;
            if(n.equals(name))continue;
            if(n.getChildCount()!=0)return null;
            if(power(n)){
                if(control!=null||!label(n).matches("开关|电源|开|关|已开启|已关闭|"))return null;
                control=n;
            }else if(n.isClickable()||n.isCheckable()||!label(n).matches("在线|开|关|已开启|已关闭|"))return null;
        }
        return fresh(name)&&value.equals(label(name))&&fresh(control)&&power(control)
                &&card.equals(name.getParent())&&card.equals(control.getParent())?control:null;
    }
    private String cameraStatus(String text){
        if(text.matches("(?:(?:当前)?(?:设备|摄像头|摄像机))?(?:已)?离线"))return "cameraOffline";
        if(text.matches("(?:(?:当前)?(?:设备|摄像头|摄像机))?(?:已|处于)?休眠(?:中|状态)?"))return "cameraSleep";
        if(text.matches("(?:正在(?:加载|连接)(?:中|设备|视频|画面|摄像头|摄像机)?|加载中|连接中)(?:…+|\\.+)?"))return "cameraLoading";
        return "";
    }
    // Report only fixed, unambiguous UI states, never media or free-form labels.
    private String cameraPage(){
        List<AccessibilityNodeInfo> nodes=page();
        if(nodes==null)return "cameraOpened";
        String found="";
        int names=0;
        boolean preview=false,full=false,player=false;
        for(AccessibilityNodeInfo n:nodes){
            String s=label(n);
            if(value.equals(s)){names++;continue;}
            if(s.matches(".+(?:摄像头|摄像机|监控|灯|风扇|空调|净化器|插座|窗帘)$"))return "cameraOpened";
            if(s.matches("实时画面|实时视频|实时预览|直播画面"))preview=true;
            if(s.equals("全屏"))full=true;
            if(s.matches("清晰度|云台控制|录像回放|云台|视频回放"))player=true;
            String status=cameraStatus(s);
            if(!status.isEmpty()){
                if(!found.isEmpty()&&!status.equals(found))return "cameraOpened";
                found=status;
            }
        }
        if(names!=1)return "cameraOpened";
        if(!found.isEmpty())return found;
        return preview||full&&player?"cameraPreview":"cameraOpened";
    }
    private String camera(){
        if(!MIHOME.equals(pkg)||!value.matches("[\\p{IsHan}a-zA-Z0-9]{1,14}(?:摄像头|摄像机|监控)"))return "unavailable";
        AccessibilityNodeInfo name=namedDevice();
        if(name==null||name.isCheckable())return "unavailable";
        AccessibilityNodeInfo target=name.isClickable()?name:name.getParent();
        if(!fresh(target)||!target.isClickable()||target.isCheckable()||target.isSelected()
                ||(!label(target).isEmpty()&&!value.equals(label(target))))return "unavailable";
        String role=clean(target.getClassName())+" "+clean(target.getViewIdResourceName());
        String desc=clean(target.getContentDescription());
        if(Pattern.compile("switch|toggle|button|power|unlock|record|mute|talk",Pattern.CASE_INSENSITIVE).matcher(role).find()
                ||(!desc.isEmpty()&&!value.equals(desc)))return "unavailable";
        if(!name.equals(target)){
            if(target.getChildCount()>6)return "unavailable";
            String status="";
            for(int i=0;i<target.getChildCount();i++){
                AccessibilityNodeInfo n=target.getChild(i);
                if(!fresh(n))return "unavailable";
                if(n.equals(name))continue;
                if(n.getChildCount()!=0||n.isClickable()||n.isCheckable())return "unavailable";
                if(!label(n).matches("在线|")){
                    if(!status.isEmpty())return "unavailable";
                    status=cameraStatus(label(n));
                    if(status.isEmpty())return "unavailable";
                }
            }
            if(!fresh(name)||!value.equals(label(name))||!target.equals(name.getParent()))return "unavailable";
            if(!status.isEmpty())return status;
        }
        // Only open the named entry. No capture, stream, microphone or PTZ control.
        if(!target.performAction(AccessibilityNodeInfo.ACTION_CLICK))return "unknown";
        SystemClock.sleep(1200);
        return cameraPage();
    }
    private String toggle(){
        if(!MIHOME.equals(pkg)||!value.matches("[\\p{IsHan}a-zA-Z0-9]{1,14}(?:灯|风扇|空调|空气净化器)"))return "unavailable";
        boolean want="on".equals(task);
        AccessibilityNodeInfo n=namedToggle();
        if(n==null)return "unavailable";
        if(n.isChecked()==want)return "already";
        if(!n.performAction(AccessibilityNodeInfo.ACTION_CLICK))return "unknown";
        SystemClock.sleep(1500);
        n=namedToggle();
        return n!=null && n.isChecked()==want ? "ok":"unknown";
    }
    @Override public void onStart() {
        String status="unavailable";
        try {
            ui=getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
            AccessibilityServiceInfo info=ui.getServiceInfo();
            info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
            ui.setServiceInfo(info);
            if("type".equals(task)){
                if(put(ui.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)))status="ok";
            } else if("search".equals(task))status=search();
            else if("cart".equals(task))status=cart();
            else if("camera".equals(task))status=camera();
            else if("com.qinlin.edoor".equals(pkg)&&"点击开门".equals(value)
                    &&("doorPreview".equals(task)||"unitDoor".equals(task)))status=UnitDoor.run(ui,"unitDoor".equals(task));
            else if(MIHOME.equals(pkg)&&"示例家庭".equals(value)){
                if("lightsOff".equals(task))status=MoonLights.run(ui);
                else if("lightsPreview".equals(task))status=MoonLights.preview(ui);
                else if("lightsLocate".equals(task))status=MoonLights.locate(ui);
            }
            else if("on".equals(task)||"off".equals(task))status=toggle();
        } catch (RuntimeException ignored){ status="unknown"; }
        Bundle result=new Bundle();
        result.putString("JARVIS_INPUT",status);
        finish(-1,result);
    }
}
