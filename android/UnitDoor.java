package local.jarvis.phone;

import android.app.UiAutomation;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayDeque;

/** One specific control on the authorized owner's Qinlin home screen.
 * No coordinate taps, no navigation past prompts, no storage or networking.
 * The current app renders the circular control as an unlabelled ImageView. */
final class UnitDoor {
    private static final String PKG = "com.qinlin.edoor";
    private final AccessibilityNodeInfo button, card;
    private final String label;
    private final Rect bounds;

    private UnitDoor(AccessibilityNodeInfo n, AccessibilityNodeInfo parent, Rect r) {
        button=n; card=parent; bounds=r; label=title(parent);
    }
    private static String part(CharSequence s) { return s==null?"":s.toString().trim(); }
    private static String title(AccessibilityNodeInfo n) {
        return (part(n.getText())+part(n.getContentDescription())).replaceAll("\\s+","");
    }
    private static boolean own(AccessibilityNodeInfo n) {
        return n!=null && PKG.contentEquals(part(n.getPackageName())) && n.isVisibleToUser() && n.isEnabled();
    }
    private static Rect rect(AccessibilityNodeInfo n) {
        Rect b=new Rect(); n.getBoundsInScreen(b); return b;
    }
    private static UnitDoor find(UiAutomation ui) {
        AccessibilityNodeInfo root=ui.getRootInActiveWindow();
        if(!own(root))return null;
        Rect screen=rect(root);
        if(screen.left!=0||screen.top!=0||screen.width()>=screen.height())return null;
        ArrayDeque<AccessibilityNodeInfo> pending=new ArrayDeque<>();
        pending.add(root);
        UnitDoor found=null;
        boolean home=false;
        for(int count=0;!pending.isEmpty();count++){
            if(count>=450)return null;
            AccessibilityNodeInfo n=pending.remove();
            if(!PKG.equals(part(n.getPackageName())))continue;
            if(n.isVisibleToUser()){
                if(n.isPassword()||n.isEditable())return null;
                String name=title(n);
                if(name.matches(".*(?:登录|验证码|授权申请|同意并|人脸验证|选择房屋|添加房屋|确认开门|绑定房屋|重新认证|暂不可用).*"))return null;
                Rect b=rect(n);
                if(n.isClickable()&&name.contains("首页")&&b.top>screen.height()*.72)home=true;
                if(own(n)&&n.isClickable()&&!n.isCheckable()
                        &&"android.widget.ImageView".equals(part(n.getClassName()))
                        &&(name.isEmpty()||name.equals("点击开门"))
                        &&DoorPattern.center(screen.width(),screen.height(),b.left,b.top,b.width(),b.height())){
                    AccessibilityNodeInfo parent=n.getParent();
                    if(!own(parent)||parent.isClickable()||!title(parent).contains("单元")
                            ||!rect(parent).contains(b)||found!=null)return null;
                    found=new UnitDoor(n,parent,b);
                }
            }
            for(int i=0;i<n.getChildCount();i++){
                AccessibilityNodeInfo c=n.getChild(i);
                if(c!=null)pending.add(c);
            }
        }
        return home?found:null;
    }
    private boolean same(UnitDoor other) {
        return other!=null && button.equals(other.button) && card.equals(other.card)
                && label.equals(other.label) && bounds.equals(other.bounds);
    }
    static String run(UiAutomation ui, boolean execute) {
        UnitDoor first=find(ui);
        if(first==null)return "doorUnavailable";
        SystemClock.sleep(160);
        Bitmap frame=ui.takeScreenshot();
        if(frame==null)return "doorUnavailable";
        try{
            Rect b=first.bounds;
            if(!DoorPattern.center(frame.getWidth(),frame.getHeight(),b.left,b.top,b.width(),b.height()))return "doorUnavailable";
            int[] pixels=new int[b.width()*b.height()];
            frame.getPixels(pixels,0,b.width(),b.left,b.top,b.width(),b.height());
            if(!DoorPattern.blueCircle(pixels,b.width(),b.height()))return "doorUnavailable";
        }finally{ frame.recycle(); }
        UnitDoor current=find(ui);
        if(!first.same(current))return "doorUnavailable";
        if(!execute)return "doorReady";
        if(!current.button.refresh()||!own(current.button)||!current.button.isClickable()
                ||!first.bounds.equals(rect(current.button))||!current.card.refresh()
                ||!current.card.equals(current.button.getParent())||!first.label.equals(title(current.card)))return "doorUnavailable";
        return current.button.performAction(AccessibilityNodeInfo.ACTION_CLICK)?"doorTapped":"unknown";
    }
}
