#!/bin/bash
# Pure Java fixtures. No Android device, screenshots or accessibility actions.
set -eu
cd "$(dirname "$0")/.."
jdk=build/android-install/jdk/Contents/Home
if [[ -x "$jdk/bin/javac" ]]; then PATH="$jdk/bin:$PATH"; fi
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/DoorPatternTest.java" <<'JAVA'
package local.jarvis.phone;
import java.util.Arrays;

class DoorPatternTest {
    static final int size=272;
    static final int blue=0xff218ced;
    static int[] sample(int color) {
        int[] pixels=new int[size*size];
        for(int i=0;i<pixels.length;i++){
            int x=i%size-size/2, y=i/size-size/2;
            pixels[i]=(x*x+y*y<116*116 && Math.abs(y)>10)?color:0xffffffff;
        }
        return pixels;
    }
    public static void main(String[] args){
        assert DoorPattern.center(720,1440,224,513,size,size);
        assert !DoorPattern.center(720,1440,8,513,size,size);
        assert !DoorPattern.center(720,1440,224,58,size,size);
        assert !DoorPattern.center(720,1440,224,513,size,100);
        int[] button=sample(blue);
        assert DoorPattern.blueCircle(button,size,size);
        assert !DoorPattern.blueCircle(sample(0xffe34b27),size,size);
        assert !DoorPattern.blueCircle(sample(0x00218ced),size,size);
        Arrays.fill(button,0,button.length/2,0xffffffff);
        assert !DoorPattern.blueCircle(button,size,size);
        Arrays.fill(button,blue);
        assert !DoorPattern.blueCircle(button,size,size);
        System.out.println("PASS: centered blue circle, reject off-center, rectangular, transparent, covered and wrong-color controls");
    }
}
JAVA
javac -d "$tmp" android/DoorPattern.java "$tmp/DoorPatternTest.java"
java -ea -cp "$tmp" local.jarvis.phone.DoorPatternTest
