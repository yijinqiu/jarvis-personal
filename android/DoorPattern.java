package local.jarvis.phone;

/** Pure geometry and color checks. Match a round blue icon with a light
 * margin in the middle of the portrait display, not an ad or a banner. */
final class DoorPattern {
    static boolean center(int sw,int sh,int x,int y,int w,int h) {
        return sw>=320 && sw<=2160 && sh>sw && x>=0 && y>=0 && x+w<=sw && y+h<=sh
                && Math.abs(w-h)<=w*.06 && w>=sw*.31 && w<=sw*.45
                && Math.abs(x+w*.5-sw*.5)<=sw*.055 && Math.abs(y+h*.5-sh*.5)<=sh*.105;
    }
    static boolean blueCircle(int[] rgb,int w,int h) {
        if(w<80 || h<80 || rgb.length!=w*h)return false;
        int[] area=new int[4],blue=new int[4];
        int rim=0,outer=0;
        for(int y=0;y<h;y+=3)for(int x=0;x<w;x+=3){
            float u=x/(float)w-.5f,v=y/(float)h-.5f;
            float r2=u*u+v*v;
            int p=rgb[y*w+x],r=(p>>16)&255,g=(p>>8)&255,b=p&255;
            boolean ok=(p>>>24)>230 && b>=155 && b-r>=55 && b-g>=18 && g-r>=16;
            if(r2<.33*.33){
                int q=(u<0?0:1)+(v<0?0:2);
                area[q]++;
                if(ok)blue[q]++;
            }
            if(r2>.47*.47){outer++;if(ok)rim++;}
        }
        for(int i=0;i<4;i++)if(area[i]==0||blue[i]<area[i]*.64)return false;
        return outer>0 && rim<outer*.12;
    }
}
