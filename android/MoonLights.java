package local.jarvis.phone;

import android.app.UiAutomation;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Restricted to the Mi Home 11 lighting card. Never switch families, trigger
 * scenes, infer an action from its position, or export names or view text. */
final class MoonLights {
    private static final String PKG="com.xiaomi.smarthome", FAMILY="示例家庭";
    private static final String NO="lightsUnavailable", HOME="lightsHome", PARTIAL="lightsPartial";
    private static final String READY="lightsReady", SCROLL="lightsScroll", ALREADY="lightsAlready";
    private static final Pattern PRIVATE=Pattern.compile("登录|密码|验证码|身份验证|隐私政策|用户协议|选择家庭|家庭列表|确认执行|确认关闭|授权访问|编辑设备|sign in|log in|password",Pattern.CASE_INSENSITIVE);
    private static final Pattern LIT_ROOMS=Pattern.compile("([0-9]{1,3})个房间(?:的)?灯(?:开着|亮着|已开启|已打开)");
    private static final Pattern LIT_LAMPS=Pattern.compile("([0-9]{1,3})(?:个|盏)灯(?:开着|亮着|已开启|已打开)");
    private static final Pattern OFF=Pattern.compile("(?:(?:所有|全部|全屋)(?:的)?)?灯(?:都|全|全部|均)?(?:已)?(?:关着|关闭|熄灭|关了)|所有房间(?:的)?灯(?:都|全|全部|均)?(?:已)?(?:关着|关闭|熄灭|关了)");
    private static final Pattern TOTAL=Pattern.compile("亮灯([0-9]{1,3})");
    private static String clean(CharSequence value){return value==null?"":value.toString().trim();}
    private static String id(AccessibilityNodeInfo n){
        String value=clean(n.getViewIdResourceName());
        return value.startsWith(PKG+":id/")?value.substring(PKG.length()+4):"";
    }
    private static int lit(String label,Pattern positive){
        String compact=label.replace(" ","");
        if(OFF.matcher(compact).matches())return 0;
        Matcher m=positive.matcher(compact);
        return m.matches()?Integer.parseInt(m.group(1)):-1;
    }

    private static final class Node {
        final AccessibilityNodeInfo n;
        final Node parent;
        final List<Node> children=new ArrayList<>();
        final String key,label,desc;
        Node(AccessibilityNodeInfo n, Node parent){
            this.n=n;this.parent=parent;
            key=id(n);
            desc=clean(n.getContentDescription());
            String text=clean(n.getText());
            label=text.isEmpty()?desc:text;
        }
        boolean role(String role){return clean(n.getClassName()).endsWith("."+role);}
        Node child(String wanted){
            Node result=null;
            for(Node item:children)if(item.key.equals(wanted)){
                if(result!=null)return null;
                result=item;
            }
            return result;
        }
        Node ancestor(String wanted){
            for(Node at=parent;at!=null;at=at.parent)if(at.key.equals(wanted))return at;
            return null;
        }
        boolean same(Node other){
            return other!=null&&n.getWindowId()==other.n.getWindowId()&&n.equals(other.n);
        }
        boolean fresh(){
            if(!n.refresh()||!PKG.equals(clean(n.getPackageName()))||!n.isVisibleToUser()||!n.isEnabled()||
                n.isPassword()||n.isEditable()||n.isCheckable())return false;
            Node updated=new Node(n,parent);
            return updated.key.equals(key)&&updated.label.equals(label)&&updated.desc.equals(desc);
        }
    }
    private static final class Room {
        final Node name,status,off,label;
        final int on;
        Room(Node name, Node status, Node controls){
            this.name=name;this.status=status;
            on=lit(status.label,LIT_LAMPS);
            off=controls==null?null:controls.child("a45");
            label=buttonText(off);
        }
        // Only the actual TextView under the clickable all-off frame counts.
        // The adjacent a46 is the opposite action, and c1t is not a command.
        private static Node buttonText(Node off){
            if(off==null||!off.role("FrameLayout")||!off.n.isEnabled()||!off.n.isClickable()||off.n.isCheckable()||
               !off.label.matches("全关|")||!off.desc.matches("全关|")||off.children.size()!=1)return null;
            Node layout=off.children.get(0);
            if(!layout.role("LinearLayout")||layout.n.isClickable())return null;
            Node label=layout.child("ei8");
            if(label==null||!label.role("TextView")||!"全关".equals(label.label)||!label.desc.matches("全关|"))return null;
            for(Node item:layout.children)if(item!=label&&(!item.key.equals("be5")||item.n.isClickable()||item.label.contains("开")))return null;
            return label;
        }
    }
    private final List<Node> items=new ArrayList<>();
    private final List<Room> rooms=new ArrayList<>();
    private Node home,title,card,summary,horizontal,vertical;
    private int total=-1,on=-1,visits;
    private boolean invalid,offline;
    private boolean read(AccessibilityNodeInfo n,Node parent,int depth){
        if(n==null||++visits>1000||depth>50)return false;
        if(parent!=null&&!n.isVisibleToUser())return true;
        if(!PKG.equals(clean(n.getPackageName()))||n.isPassword()||n.isEditable())return false;
        Node a=new Node(n,parent);
        if(PRIVATE.matcher(a.label+" "+a.desc).find())return false;
        items.add(a);
        if(parent!=null)parent.children.add(a);
        for(int i=0;i<n.getChildCount();i++)if(!read(n.getChild(i),a,depth+1))return false;
        return true;
    }
    private static MoonLights page(UiAutomation ui){
        MoonLights p=new MoonLights();
        if(!p.read(ui.getRootInActiveWindow(),null,0))return null;
        p.parse();
        return p;
    }
    private void parse(){
        // The selector has two representations of the *same* family. Reject
        // an overlay, stale sibling, second selector, or a device with this name.
        for(Node a:items){
            if(a.key.equals("bci")){if(home!=null){home=null;return;}home=a;}
            if(a.key.equals("bch")){if(title!=null){home=null;return;}title=a;}
        }
        if(home==null||title==null||home.parent==null||home.parent!=title.parent||!home.parent.key.equals("c_n")||
           !home.role("Spinner")||!title.role("TextView")||!home.n.isEnabled()||!home.n.isClickable()||
           !FAMILY.equals(home.label)||!FAMILY.equals(title.label)){home=null;return;}

        for(Node a:items){
            if(!a.key.equals("a5c")||!"照明".equals(a.label)||a.parent==null)continue;
            Node grid=a.parent.child("da6"),v=a.parent.ancestor("da6");
            if(grid==null||v==null||v.ancestor("fbu")==null||!grid.role("GridView")||!v.role("GridView"))continue;
            if(card!=null){invalid=true;return;}
            card=a;summary=a.parent.child("a5a");horizontal=grid;vertical=v;
        }
        if(card==null||summary==null){invalid=true;return;}
        on=lit(summary.label,LIT_ROOMS);
        Set<String> names=new HashSet<>();
        for(Node a:items){
            if(a.key.equals("e2h")&&a.ancestor("da6")==vertical&&a.ancestor("a3q")!=null){
                Matcher m=TOTAL.matcher(a.label.replace(" ",""));
                if(m.matches()){
                    if(total!=-1){invalid=true;return;}
                    total=Integer.parseInt(m.group(1));
                }
            }
            if(a.ancestor("da6")!=horizontal)continue;
            if(a.label.matches(".*(?:离线|无响应|不可用|未连接|加载中|故障).*"))offline=true;
            if(!a.key.equals("a5c")||a.parent==null||a.parent.parent==null||
               !a.parent.parent.role("FrameLayout")||a.parent.parent.parent!=horizontal)continue;
            Node status=a.parent.child("a5a");
            if(status==null||a.label.isEmpty()||!names.add(a.label)){invalid=true;return;}
            rooms.add(new Room(a,status,a.parent.child("adc")));
        }
    }
    private boolean verified(){
        if(home==null||invalid||offline||on>0||total>0||on!=0&&total!=0)return false;
        for(Room r:rooms)if(r.on!=0)return false;
        return true;
    }
    private Room candidate(){
        for(Room r:rooms)if(r.on>0&&r.label!=null)return r;
        return null;
    }
    private String status(){
        if(home==null)return HOME;
        if(invalid)return NO;
        if(verified())return ALREADY;
        if(on<=0||total==0)return NO;
        return candidate()!=null?READY:SCROLL;
    }
    // Preview does not even scroll. Locate can reveal a clipped full-off
    // control but never performs ACTION_CLICK. Neither returns page content.
    static String preview(UiAutomation ui){
        MoonLights p=page(ui);
        return p==null?NO:p.status();
    }
    static String locate(UiAutomation ui){return run(ui,false);}
    static String run(UiAutomation ui){return run(ui,true);}

    private static final class Scroll {
        boolean revealed;
        int forward,back;
        private static boolean touch(UiAutomation ui,long start,int phase,float x,float y){
            MotionEvent event=MotionEvent.obtain(start,SystemClock.uptimeMillis(),phase,x,y,0);
            event.setSource(InputDevice.SOURCE_TOUCHSCREEN);
            try{return ui.injectInputEvent(event,true);}
            finally{event.recycle();}
        }
        // Showing the clipped child with ACTION_SHOW_ON_SCREEN can also
        // scroll the household title away. Make one short drag within the
        // verified room card, starting above the buttons, with no tap path.
        private boolean reveal(UiAutomation ui,MoonLights p,Room r){
            Rect box=new Rect(),button=new Rect(),list=new Rect();
            r.name.parent.n.getBoundsInScreen(box);
            r.off.n.getBoundsInScreen(button);
            p.horizontal.n.getBoundsInScreen(list);
            if(!box.intersect(list)||box.width()<list.width()*0.45f||
               box.height()<list.width()*0.40f||box.height()>list.width()*0.75f||
               button.height()<=0||button.height()>box.height()*0.16f||
               button.top<box.top+box.height()*0.78f)return false;
            float x=box.left+box.width()*0.53f,y=box.top+box.height()*0.52f;
            float distance=box.height()*0.44f;
            if(!r.off.fresh()||!r.status.fresh()||!r.name.fresh()||!p.home.fresh()||!p.title.fresh())return false;
            long start=SystemClock.uptimeMillis();
            boolean done=false;
            try{
                if(!touch(ui,start,MotionEvent.ACTION_DOWN,x,y))return false;
                // Cross touch slop immediately. If a move fails, cancel the
                // drag. Never send UP at or near the original touch position.
                for(int step=0;step<=12;step++){
                    if(!touch(ui,start,MotionEvent.ACTION_MOVE,x,y-distance*(0.25f+step/16f)))return false;
                    SystemClock.sleep(16);
                }
                SystemClock.sleep(70);
                done=touch(ui,start,MotionEvent.ACTION_UP,x,y-distance);
                return done;
            }finally{
                if(!done)touch(ui,start,MotionEvent.ACTION_CANCEL,x,y-distance);
            }
        }
        boolean move(UiAutomation ui,MoonLights p){
            if(!p.home.fresh()||!p.title.fresh()||!p.card.fresh()||!p.summary.fresh())return false;
            if(!revealed&&p.vertical.n.isScrollable()&&p.vertical.fresh())for(Room r:p.rooms){
                if(r.on<=0||r.off==null||r.label!=null)continue;
                revealed=true;
                if(reveal(ui,p,r))return true;
                break;
            }
            Bundle args=new Bundle();
            if(!p.horizontal.n.isScrollable()||!p.horizontal.fresh())return false;
            args.putFloat(AccessibilityNodeInfo.ACTION_ARGUMENT_SCROLL_AMOUNT_FLOAT,0.70f);
            if(forward++<6&&back==0&&p.horizontal.n.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD,args))return true;
            return back++<8&&p.horizontal.n.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD,args);
        }
    }

    private boolean press(UiAutomation ui,Room first,long deadline){
        MoonLights p=page(ui);
        if(p==null||!READY.equals(p.status())||!home.same(p.home)||!card.same(p.card))return false;
        Room next=p.candidate();
        if(next==null||!next.name.label.equals(first.name.label)||!next.off.same(first.off)||!next.label.same(first.label)||
           !p.card.fresh()||!p.summary.fresh()||!next.name.fresh()||!next.status.fresh()||!next.label.fresh()||
           !next.off.fresh()||!p.home.fresh()||!p.title.fresh()||!next.off.n.isClickable())return false;
        return SystemClock.uptimeMillis()<deadline&&next.off.n.performAction(AccessibilityNodeInfo.ACTION_CLICK);
    }
    private boolean roomOff(String name){
        for(Room r:rooms)if(r.name.label.equals(name))return r.on==0;
        return false;
    }
    private static String run(UiAutomation ui,boolean execute){
        long deadline=SystemClock.uptimeMillis()+16000;
        Set<String> sent=new HashSet<>();
        Scroll scroll=new Scroll();
        try{
            for(int i=0;i<24&&SystemClock.uptimeMillis()<deadline;i++){
                MoonLights p=page(ui);
                String state=p==null?NO:p.status();
                if(ALREADY.equals(state)){
                    SystemClock.sleep(400);
                    MoonLights after=page(ui);
                    if(after!=null&&after.verified()&&after.home.same(p.home))return sent.isEmpty()?ALREADY:"lightsOff";
                    return sent.isEmpty()?NO:PARTIAL;
                }
                if(SCROLL.equals(state)&&scroll.move(ui,p)){SystemClock.sleep(450);continue;}
                if(!execute||!READY.equals(state))return sent.isEmpty()?state:PARTIAL;
                Room room=p.candidate();
                if(room==null||!sent.add(room.name.label)||!p.press(ui,room,deadline))return PARTIAL;
                // No retry of a write. Wait for the same room to reflect off
                // before considering any other room. Never infer global success.
                boolean changed=false;
                for(int poll=0;poll<5&&SystemClock.uptimeMillis()<deadline;poll++){
                    SystemClock.sleep(500);
                    MoonLights check=page(ui);
                    if(check==null||check.invalid||!p.home.same(check.home))return PARTIAL;
                    if(check.roomOff(room.name.label)||check.verified()){changed=true;break;}
                }
                if(!changed)return PARTIAL;
            }
            return sent.isEmpty()?NO:PARTIAL;
        }catch(RuntimeException ignored){return sent.isEmpty()?NO:PARTIAL;}
    }
}
