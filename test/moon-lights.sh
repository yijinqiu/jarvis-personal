#!/bin/bash
# Offline Java fixtures only. No emulator, Android SDK, or device.
set -eu
cd "$(dirname "$0")/.."
jdk=build/android-install/jdk/Contents/Home
if [[ -x "$jdk/bin/javac" ]]; then PATH="$jdk/bin:$PATH"; fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/Bundle.java" <<'JAVA'
package android.os;
public class Bundle {public void putFloat(String k,float v){}}
JAVA
cat > "$tmp/SystemClock.java" <<'JAVA'
package android.os;
public class SystemClock {
    static long time;
    public static long uptimeMillis(){return time;}
    public static void sleep(long dt){time+=dt;}
}
JAVA
cat > "$tmp/Rect.java" <<'JAVA'
package android.graphics;
public class Rect {
    public int left,top,right,bottom;
    public int width(){return right-left;}
    public int height(){return bottom-top;}
    public boolean intersect(Rect r){
        left=Math.max(left,r.left);top=Math.max(top,r.top);
        right=Math.min(right,r.right);bottom=Math.min(bottom,r.bottom);
        return width()>0&&height()>0;
    }
}
JAVA
cat > "$tmp/MotionEvent.java" <<'JAVA'
package android.view;
public class MotionEvent {
    public static final int ACTION_DOWN=0,ACTION_UP=1,ACTION_MOVE=2,ACTION_CANCEL=3;
    public int action;
    public float x,y;
    public static MotionEvent obtain(long start,long now,int action,float x,float y,int meta){
        MotionEvent m=new MotionEvent();m.action=action;m.x=x;m.y=y;return m;
    }
    public void setSource(int source){}
    public void recycle(){}
}
JAVA
cat > "$tmp/InputDevice.java" <<'JAVA'
package android.view;
public class InputDevice {public static final int SOURCE_TOUCHSCREEN=1;}
JAVA
cat > "$tmp/UiAutomation.java" <<'JAVA'
package android.app;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityNodeInfo;
public class UiAutomation {
    public AccessibilityNodeInfo root;
    public Runnable before;
    public Runnable onDrag;
    public boolean abort;
    public int drags,cancels;
    private MotionEvent start,previous;
    public boolean injectInputEvent(MotionEvent m,boolean sync){
        if(!sync)throw new AssertionError("asynchronous injection");
        if(m.action==MotionEvent.ACTION_DOWN){
            if(m.y>910||m.y<850)throw new AssertionError("drag starts outside safe region");
            start=previous=m;
        }else if(m.action==MotionEvent.ACTION_MOVE){
            if(m.x!=start.x||m.y>=previous.y)throw new AssertionError("invalid move");
            if(abort)return false;
            previous=m;
        }else if(m.action==MotionEvent.ACTION_UP){
            if(m.x!=start.x||start.y-m.y<130||start.y-m.y>180||previous.y!=m.y)throw new AssertionError("invalid up");
            drags++;
            if(onDrag!=null)onDrag.run();
        }else if(m.action==MotionEvent.ACTION_CANCEL)cancels++;
        return true;
    }
    public int reads;
    public AccessibilityNodeInfo getRootInActiveWindow(){
        if(++reads==2&&before!=null)before.run();
        return root;
    }
}
JAVA
cat > "$tmp/AccessibilityNodeInfo.java" <<'JAVA'
package android.view.accessibility;
import android.os.Bundle;
import java.util.*;
public class AccessibilityNodeInfo {
    public static final int ACTION_CLICK=1, ACTION_SCROLL_FORWARD=2, ACTION_SCROLL_BACKWARD=3;
    public static final String ACTION_ARGUMENT_SCROLL_AMOUNT_FLOAT="amount";
    public String key,text,cls,pkg="com.xiaomi.smarthome",desc="";
    public boolean visible=true,enabled=true,clickable,checkable,scrollable;
    public int clicks,scrolls;
    public Runnable onClick,onScroll;
    public List<AccessibilityNodeInfo> children=new ArrayList<>();
    public AccessibilityNodeInfo(String key,String cls,String text,AccessibilityNodeInfo... items){
        this.key=key;this.cls=cls;this.text=text;children.addAll(Arrays.asList(items));
    }
    public String getPackageName(){return pkg;}
    public String getText(){return text;}
    public String getClassName(){return "android.view."+cls;}
    public String getContentDescription(){return desc;}
    public String getViewIdResourceName(){return pkg+":id/"+key;}
    public boolean isPassword(){return false;}
    public boolean isEditable(){return false;}
    public boolean isEnabled(){return enabled;}
    public boolean isVisibleToUser(){return visible;}
    public boolean isClickable(){return clickable;}
    public boolean isCheckable(){return checkable;}
    public boolean isScrollable(){return scrollable;}
    public void getBoundsInScreen(android.graphics.Rect r){
        r.left=24;r.right=key.equals("da6")?696:530;
        r.top=key.equals("a45")?1052:700;r.bottom=1064;
    }
    public int getWindowId(){return 7;}
    public int getChildCount(){return children.size();}
    public AccessibilityNodeInfo getChild(int index){return children.get(index);}
    public boolean refresh(){return true;}
    public boolean performAction(int op,Bundle args){return performAction(op);}
    public boolean performAction(int op){
        if(op==ACTION_CLICK){
            clicks++;
            if(onClick==null)throw new AssertionError("wrong click "+key);
            onClick.run();
            return true;
        }
        scrolls++;
        if(onScroll==null)return false;
        onScroll.run();return true;
    }
}
JAVA
cat > "$tmp/MoonLightsCheck.java" <<'JAVA'
package local.jarvis.phone;
import android.app.UiAutomation;
import android.view.accessibility.AccessibilityNodeInfo;
class MoonLightsCheck {
    static class N extends AccessibilityNodeInfo {
        N(String key,String cls,String text,N... children){super(key,cls,text,children);}
        N(String key,String text){this(key,"TextView",text);}
        N(String key,N... children){this(key,"ViewGroup","",children);}
    }
    final UiAutomation ui=new UiAutomation();
    final N family=new N("bci","Spinner","示例家庭"), title=new N("bch","示例家庭");
    final N total=new N("e2h","亮灯 2"), summary=new N("a5a","2个房间灯开着"), name=new N("a5c","照明");
    final N rooms=new N("da6","GridView",""), unrelated=new N("e2h","关着 3");
    final N card=new N("card",new N("a5d",""),name,summary,new N("c1t",""),rooms);
    final N grid=new N("da6","GridView","",new N("bdl",new N("dii",new N("a3q",new N("stats",total,unrelated)))),card);
    int count=2;
    class Room {
        N label=new N("ei8","全关"), state=new N("a5a","1个灯亮着");
        N off=new N("a45","FrameLayout","",new N("","LinearLayout","",new N("be5",""),label));
        N on=new N("a46","FrameLayout","",new N("","LinearLayout","",new N("ei9","全开")));
        Room(String name){
            off.clickable=on.clickable=true;
            off.onClick=()->{
                if(!"1个灯亮着".equals(state.text))throw new AssertionError("already off");
                state.text="灯全关着";count--;
                total.text="亮灯 "+count;
                summary.text=count==0?"所有灯都关着":count+"个房间灯开着";
            };
            rooms.children.add(new N("","FrameLayout","",new N("room",new N("a5c",name),state,new N("adc",on,off))));
        }
    }
    Room a=new Room("A"), b=new Room("B");
    MoonLightsCheck(){
        family.clickable=grid.scrollable=true;
        ui.root=new N("root",new N("c_n",family,title),new N("fbu",grid));
    }
    static void eq(Object a,Object b){if(!a.equals(b))throw new AssertionError(a+" != "+b);}
    void check(String expected,int clicks){
        eq(MoonLights.run(ui),expected);
        eq(a.off.clicks+b.off.clicks,clicks);eq(a.on.clicks+b.on.clicks,0);
    }
    public static void main(String[] args){
        MoonLightsCheck f=new MoonLightsCheck();
        eq(MoonLights.preview(f.ui),"lightsReady");
        eq(MoonLights.locate(f.ui),"lightsReady");
        eq(f.a.off.clicks+f.b.off.clicks,0);
        f.check("lightsOff",2);f.check("lightsAlready",2);
        f=new MoonLightsCheck();
        f.family.text="其它家";f.check("lightsHome",0);
        f=new MoonLightsCheck();
        f.title.text="其它家";f.check("lightsHome",0);
        f=new MoonLightsCheck();
        f.ui.root.children.add(new N("bci","Spinner","示例家庭"));f.check("lightsHome",0);
        f=new MoonLightsCheck();
        f.ui.root.children.add(new N("prompt","验证码登录"));f.check("lightsUnavailable",0);
        f=new MoonLightsCheck();
        f.name.text="场景";f.check("lightsUnavailable",0);
        f=new MoonLightsCheck();
        f.ui.root.pkg="example";f.check("lightsUnavailable",0);
        f=new MoonLightsCheck();
        f.a.label.text=f.b.label.text="全开";f.check("lightsScroll",0);
        f=new MoonLightsCheck();
        final Room clipped=f.a;
        clipped.label.visible=false;
        f.b.label.visible=false;
        f.ui.onDrag=()->clipped.label.visible=true;
        eq(MoonLights.preview(f.ui),"lightsScroll");
        eq(f.ui.drags,0);
        eq(MoonLights.locate(f.ui),"lightsReady");
        eq(f.ui.drags,1);eq(clipped.off.clicks,0);
        f=new MoonLightsCheck();
        f.a.label.visible=f.b.label.visible=false;
        f.ui.abort=true;
        eq(MoonLights.locate(f.ui),"lightsScroll");
        eq(f.ui.cancels,1);eq(f.ui.drags,0);
        f=new MoonLightsCheck();
        final MoonLightsCheck moved=f;
        f.a.label.visible=f.b.label.visible=false;
        f.ui.onDrag=()->{moved.title.visible=false;moved.a.label.visible=true;};
        f.check("lightsHome",0);
        f=new MoonLightsCheck();
        final MoonLightsCheck stale=f;
        f.ui.before=()->stale.title.text="其他家庭";f.check("lightsPartial",0);
        f=new MoonLightsCheck();
        f.a.off.onClick=()->{};f.check("lightsPartial",1);
        f=new MoonLightsCheck();
        f.rooms.children.remove(1);f.check("lightsPartial",1);
        f=new MoonLightsCheck();
        f.a.state.text=f.b.state.text="灯全关着";
        f.total.text="亮灯 0";f.summary.text="灯全部关闭";f.check("lightsAlready",0);
        f.summary.text="仍有亮灯";f.total.text="亮灯 1";f.check("lightsUnavailable",0);
        f=new MoonLightsCheck();
        f.a.state.text="离线";f.check("lightsPartial",1);
        System.out.println("PASS: household binding, lighting scope, scroll-only locate, exact off-only button, no repeated writes, whole-home verification");
    }
}
JAVA
javac --release 8 -encoding UTF-8 -d "$tmp" "$tmp/"*.java android/MoonLights.java
java -cp "$tmp" local.jarvis.phone.MoonLightsCheck
