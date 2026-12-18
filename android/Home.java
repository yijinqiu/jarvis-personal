package local.jarvis.phone;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Outline;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextClock;
import android.widget.TextView;
import android.widget.Toast;

/** The virtual phone's HOME activity. No exported shortcuts, service, network
 * permission or background polling. Ignore all incoming Intent data. */
public final class Home extends Activity {
    private static final String[][] APPS = {
        {"淘宝","com.taobao.taobao"}, {"小红书","com.xingin.xhs"},
        {"米家","com.xiaomi.smarthome"}, {"亲邻开门","com.qinlin.edoor"},
        {"淘宝闪购","me.ele"}
    };
    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        Sky root=new Sky(this);
        root.setFitsSystemWindows(true);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.addView(new View(this),new LinearLayout.LayoutParams(1,0,0.65f));
        TextClock time=new TextClock(this);
        time.setFormat12Hour("HH:mm");
        time.setFormat24Hour("HH:mm");
        time.setGravity(Gravity.CENTER);
        time.setTypeface(Typeface.create("sans-serif-light",Typeface.NORMAL));
        time.setTextSize(69);
        time.setIncludeFontPadding(false);
        time.setLetterSpacing(-0.045f);
        time.setTextColor(Color.WHITE);
        root.addView(time);
        TextClock date=new TextClock(this);
        date.setGravity(Gravity.CENTER);
        date.setFormat12Hour("yyyy'年'M'月'd'日'");
        date.setFormat24Hour(date.getFormat12Hour());
        date.setTextLocale(java.util.Locale.SIMPLIFIED_CHINESE);
        date.setTextSize(15);
        date.setTextColor(0xFFE3EDFF);
        root.addView(date);
        root.addView(new View(this),new LinearLayout.LayoutParams(1,0,1.05f));
        for(int start:new int[]{0,3}){
            LinearLayout row=new LinearLayout(this);
            row.setGravity(Gravity.CENTER_HORIZONTAL);
            for(int i=start;i<Math.min(start+3,APPS.length);i++) {
                row.addView(icon(APPS[i][0],APPS[i][1]),dp(104),dp(111));
            }
            root.addView(row);
        }
        root.addView(new View(this),new LinearLayout.LayoutParams(1,0,0.52f));
        setContentView(root);
    }
    private View icon(String title,String pkg) {
        LinearLayout item=new LinearLayout(this);
        item.setOrientation(LinearLayout.VERTICAL);
        item.setGravity(Gravity.CENTER_HORIZONTAL);
        item.setContentDescription(title);
        ImageView image=new ImageView(this);
        image.setOutlineProvider(new Tile());
        image.setClipToOutline(true);
        try {image.setImageDrawable(getPackageManager().getApplicationIcon(pkg));}
        catch(PackageManager.NameNotFoundException e){image.setImageResource(android.R.drawable.sym_def_app_icon);}
        item.addView(image,dp(61),dp(61));
        TextView label=new TextView(this);
        label.setText(title);
        label.setGravity(Gravity.CENTER);
        label.setTextSize(14);
        label.setTextColor(Color.WHITE);
        label.setPadding(0,dp(7),0,0);
        item.addView(label);
        item.setOnClickListener(v->{
            Intent launch=getPackageManager().getLaunchIntentForPackage(pkg);
            if(launch!=null)try{startActivity(launch);return;}
            catch(android.content.ActivityNotFoundException | SecurityException ignored){}
            Toast.makeText(this,"暂时无法打开"+title,Toast.LENGTH_SHORT).show();
        });
        return item;
    }
    static final class Tile extends ViewOutlineProvider {
        @Override public void getOutline(View v,Outline outline) {
            outline.setRoundRect(0,0,v.getWidth(),v.getHeight(),v.getWidth()*.22f);
        }
    }
    // A static wallpaper drawn at the display resolution, with no animation timer.
    static final class Sky extends LinearLayout {
        Sky(Context c){super(c);setWillNotDraw(false);}
        @Override protected void onDraw(Canvas canvas){
            float w=getWidth(),h=getHeight();
            Paint ink=new Paint(Paint.ANTI_ALIAS_FLAG);
            ink.setShader(new LinearGradient(0,0,w,h*.64f,
                new int[]{0xFF0A183A,0xFF27459E,0xFF6D9FFD},null,Shader.TileMode.CLAMP));
            canvas.drawRect(0,0,w,h,ink);
            canvas.save();
            canvas.rotate(-22,w*.5f,h*.46f);
            for(int i=0;i<3;i++){
                float y=h*(.353f+i*.042f);
                int top=new int[]{0xFFB0D9FF,0xFF6385E9,0xFF233975}[i];
                int base=new int[]{0xFF4F85EB,0xFF284284,0xFF080F21}[i];
                ink.setShader(new LinearGradient(w*.32f,y,w*.44f,y+h*(i==2?.33f:.12f),
                        top,base,Shader.TileMode.CLAMP));
                canvas.drawOval(new RectF(-w*1.75f,y,2.95f*w,2.35f*h),ink);
            }
            canvas.restore();
        }
    }
}
