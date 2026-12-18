// Pixel assets use a fixed grid. Only decorative canvases are drawn here.
const paths = {
  bell:'M7 1H9V2H11V3H12V4H13V10H14V11H15V13H1V11H2V10H3V4H4V3H5V2H7ZM6 4V5H5V10H4V11H12V10H11V5H10V4ZM6 14H10V15H9V16H7V15H6Z',
  bulb:'M5 1H11V2H13V4H14V8H13V9H12V10H11V12H5V10H4V9H3V8H2V4H3V2H5ZM6 3H10V4H12V7H11V8H10V10H9V6H7V10H6V8H5V7H4V4H6ZM5 13H11V15H5Z',
  camera:'M1 3H11V6H12V5H14V4H15V12H14V11H12V10H11V13H1ZM3 5H9V11H3ZM4 6H7V8H4Z',
  grid:'M1 1H7V7H1ZM3 3V5H5V3ZM9 1H15V7H9ZM11 3V5H13V3ZM1 9H7V15H1ZM3 11V13H5V11ZM9 9H15V15H9ZM11 11V13H13V11Z',
  edit:'M11 1H13V2H14V3H15V5H14V6H13V7H12V8H11V9H10V10H9V11H8V12H7V13H6V14H1V9H2V8H3V7H4V6H5V5H6V4H7V3H8V4H9V5H8V6H7V7H6V8H5V9H4V10H3V12H5V11H6V10H7V9H8V8H9V7H10V6H11V5H10V4H9V3H10V2H11Z',
  arrow:'M3 7H5V5H7V3H9V5H11V7H13V9H10V8H9V14H7V8H6V9H3Z',
  web:'M4 2H14V12H12V5H11V6H10V7H9V8H8V9H7V10H6V11H5V12H4V13H3V14H1V12H2V11H3V10H4V9H5V8H6V7H7V6H8V5H9V4H4Z',
  more:'M1 7H4V10H1ZM6 7H9V10H6ZM11 7H14V10H11Z',
  box:'M1 2H15V14H1ZM3 4V12H13V4ZM4 5H6V6H7V7H8V8H7V9H6V10H4V9H5V8H6V7H5V6H4ZM8 9H12V10H8Z',
  display:'M1 2H15V12H10V13H12V15H4V13H6V12H1ZM3 4V10H13V4ZM4 5H8V6H5V7H4Z',
  folder:'M1 2H7V3H8V4H15V14H1ZM3 4V6H13V5H7V4ZM3 8V12H13V8Z',
  tune:'M6 1H10V3H12V2H14V5H13V6H15V10H13V11H14V14H12V13H10V15H6V13H4V14H2V11H3V10H1V6H3V5H2V2H4V3H6ZM6 5V6H5V10H6V11H10V10H11V6H10V5ZM7 7H9V9H7Z',
  search:'M4 1H10V2H11V3H12V4H13V10H12V11H13V12H14V13H15V15H13V14H12V13H11V12H10V13H4V12H3V11H2V10H1V4H2V3H3V2H4ZM4 4V5H3V9H4V10H5V11H9V10H10V9H11V5H10V4H9V3H5V4Z',
  left:'M7 2H9V4H7V6H5V7H15V9H5V10H7V12H9V14H7V12H5V10H3V9H1V7H3V6H5V4H7Z',
  plus:'M7 2H9V7H14V9H9V14H7V9H2V7H7Z',
  expand:'M1 1H7V3H3V7H1ZM9 1H15V7H13V3H9ZM1 9H3V13H7V15H1ZM13 9H15V15H9V13H13Z',
  refresh:'M5 1H11V2H12V3H13V1H15V7H9V5H12V4H11V3H5V4H4V5H3V7H1V5H2V3H3V2H5ZM1 9H7V11H4V12H5V13H11V12H12V11H13V9H15V11H14V13H13V14H11V15H5V14H4V13H3V15H1Z',
  upload:'M7 1H9V3H11V5H13V7H11V6H9V11H7V6H5V7H3V5H5V3H7ZM1 10H3V13H13V10H15V15H1Z',
  mic:'M6 1H10V2H11V9H10V10H6V9H5V2H6ZM2 7H4V10H5V11H11V10H12V7H14V10H13V11H12V12H9V15H7V12H4V11H3V10H2Z',
  file:'M2 1H10V3H12V5H14V15H2ZM4 3V13H12V7H8V3ZM5 8H11V9H5ZM5 10H10V11H5Z',
  network:'M5 1H11V2H13V3H15V5H13V4H11V3H5V4H3V5H1V3H3V2H5ZM5 6H11V7H13V9H11V8H5V9H3V7H5ZM7 11H9V13H7Z',
  chip:'M3 3H5V1H7V3H9V1H11V3H13V5H15V7H13V9H15V11H13V13H11V15H9V13H7V15H5V13H3V11H1V9H3V7H1V5H3ZM5 5V11H11V5ZM7 7H9V9H7Z',
  lock:'M5 1H11V2H12V6H14V15H2V6H4V2H5ZM6 3V6H10V3ZM7 9V12H9V9Z',
  close:'M2 2H4V4H6V6H10V4H12V2H14V4H12V6H10V10H12V12H14V14H12V12H10V10H6V12H4V14H2V12H4V10H6V6H4V4H2Z'
}
export function icon(name, node=document.createElement('i')){
  node.setAttribute('aria-hidden','true')
  node.innerHTML='<svg viewBox="0 0 16 16" fill="currentColor" fill-rule="evenodd" shape-rendering="crispEdges"><path d="'+paths[name]+'"/></svg>'
  return node
}
function bitmap(g,x,y,rows,palette){
  rows.forEach((row,v)=>[...row].forEach((ch,u)=>{
    if(palette[ch]){g.fillStyle=palette[ch];g.fillRect(x+u,y+v,1,1)}
  }))
}
function logo(c){
  const g=c.getContext('2d')
  const type=['1111111','0011100','1111110','1100011','1111111','0111111',
              '0000110','0110110','1100011','1100011','0011100','1100000',
              '0000110','1100011','1100011','1100011','0011100','1100000',
              '0000110','1111111','1111110','1100011','0011100','0111110',
              '1100110','1100011','1111000','1100011','0011100','0000011',
              '1100110','1100011','1101100','0110110','0011100','0000011',
              '0111100','1100011','1100111','0011100','1111111','1111110']
  const rows=Array.from({length:7},(_,i)=>type.slice(i*6,i*6+6).join('00'))
  bitmap(g,0,1,rows,{1:'#227f8b'})
  bitmap(g,0,0,rows,{1:'#79ffe1'})
}
function robot(c){
  const g=c.getContext('2d')
  const head=[
    '              aaa              ',
    '             aywya             ',
    '             ayaya             ',
    '              aaa              ',
    '               c               ',
    '               c               ',
    '      bbbbbbbbbbbbbbbbbbb      ',
    '    bbwwwwwwwwwwwwwwwwwwwbb    ',
    '   bwwcccccccccccccccccccwwb   ',
    '   bwccccccccccccccccccccccb   ',
    '  bccctttttttttttttttttttcccb  ',
    '  bcckdddddddddddddddddddkccb  ',
    'abbckddnnnnnnnnnnnnnnnnnddkcbba',
    'aybckdnnnnnnnnnnnnnnnnnnndkcbya',
    'aybckdnnnwwwnnnnnnnwwwnnndkcbya',
    'aybckdnnncccnnnnnnncccnnndkcbya',
    'aobckdnnncccnnnnnnncccnnndkcboa',
    'aobtkdnnncccnnnnnnncccnnndktboa',
    ' abbtkdnntttnnnnnnntttnndktbba ',
    '  bttkddnnnnnnnnnnnnnnnddkttb  ',
    '   bctkkkkkkkkkkkkkkkkkkktcb   ',
    '   btccccttttttttttttttccctb   ',
    '    bbttccccccbbbccccccttbb    ',
    '      bbtssssssssssssstbb      ',
    '        bbbbbbbbbbbbbbb        ',
    '           kkkkkkkkk           ',
    '     bbb  bcccccccccb  bbb     ',
    '    bwwcb bwwwwwwwwwb bcwwb    ',
    '    bcccb bcccaaacccb bcccb    ',
    '    btttb btttayatttb btttb    ',
    '     bbb   btttttttb   bbb     ',
    '            bbbbbbb            ',
    '             c   c             ',
    '              t t              '
  ]
  bitmap(g,0,0,head,{a:'#e98955',y:'#ffd16b',o:'#bb5c48',b:'#131739',k:'#080f24',w:'#dbfff1',t:'#2cbebb',c:'#68f9dc',s:'#247693',d:'#182a49',n:'#0b152d'})
}
function city(c){
  const g=c.getContext('2d'),w=c.width,h=c.height
  const narrow=w<160,wide=w>300
  let seed=w+31
  const rnd=n=>((seed=seed*16807%2147483647)%n)
  function rect(x,y,a,b,color){g.fillStyle=color;g.fillRect(Math.round(x),Math.round(y),a,b)}
  const horizon=narrow?h-40:h-18
  const sky=['#10132c','#141737','#191b43','#202052','#272663','#352e79','#493c8c','#60529f','#9462aa','#d87b9a']
  for(let i=0;i<h;i++)rect(0,i,w,1,sky[Math.min(sky.length-1,Math.floor(i*sky.length/horizon))])
  function star(x,y){
    rect(x-2,y,5,1,'#937acd');rect(x,y-2,1,5,'#937acd');rect(x,y,1,1,'#f1fcff')
  }
  for(let i=0;i<w*.58;i++){
    const x=rnd(w),y=rnd(horizon-7)
    if(i%14===2)star(x,y)
    else rect(x,y,1,1,['#b8afed','#8179cc','#6052aa','#5fcee4'][rnd(4)])
  }
  const r=narrow?15:wide?21:16,mx=Math.floor(w*(narrow?.35:wide?.62:.58)),my=horizon-r-8
  for(let i=-r;i<=r;i++) {
    const radius=Math.round(Math.sqrt(r*r-i*i))
    if(i<4||i%4!==0)rect(mx-radius,my+i,2*radius,1,['#ffde88','#ffc174','#ff986c','#f47883'][Math.min(3,Math.floor((i+r)*2/r))])
  }
  for(let i=0;i<Math.floor(w/14);i++){
    const x=rnd(w),y=horizon-2-rnd(22)
    rect(x,y,6+rnd(21),1,'#f2a3cf50');rect(x+4,y-1,6+rnd(9),1,'#dfafdc4a')
  }
  for(let i=0;i<3;i++){
    const x=rnd(w-20)+10,y=rnd(21)+8
    for(let j=0;j<9;j++)rect(x-j*2,y+j,2,1,'rgba(101,240,224,'+(j/12)+')')
  }
  // Individual illuminated windows, setbacks, rooftop masts and neon signboards.
  for(let layer=0;layer<3;layer++){
    const wall=['#514695','#292958','#111632'][layer]
    const side=['#463980','#20234f','#0b1129'][layer]
    for(let x=-2;x<w;){
      const size=5+layer*4+rnd(10),base=horizon-(narrow?5:2)+layer*(narrow?17:8)
      let y=base-rnd(narrow?32:18)
      if(x>w*.83||x<w*.08)y-=rnd(narrow?34:24)
      if(narrow&&x>w*.65)y-=12
      const corner=x+Math.floor(size*.65)
      rect(x,y,size,h-y,wall);rect(corner,y,x+size-corner,h-y,side)
      if(rnd(4)){
        rect(x+1,y-3,size-3,3,wall)
        if(!rnd(2)){
          const mast=4+rnd(9)
          rect(x+2,y-3-mast,1,mast,wall);rect(x+2,y-3-mast,1,1,'#ff9798')
        }
      }
      const lights=['#95baff','#65d5dc','#9386f9','#f4a99c','#ffdc87']
      const glow=lights[rnd(lights.length)]
      if(layer>0&&rnd(3)===0){
        rect(corner-2,y+2,1,Math.min(14,h-y),glow)
        rect(x+2,y+2,Math.max(1,corner-4-x),1,glow)
      }
      for(let col=x+1;col<x+size-1;col+=3)for(let row=y+4;row<h;row+=4){
        if(rnd(4)===1)rect(col,row,layer?2:1,1,layer===0?'#886dc1':rnd(5)?glow:'#ffd792')
      }
      x+=size+rnd(3)
    }
  }
  if(narrow){
    // Rooftop transmission tower.
    for(let y=0;y<42;y++){
      const offset=Math.floor(y*y/210)
      rect(90-offset,48+y,offset*2+1,1,'#0c1229')
      if(y%6===0)rect(88-offset,48+y,offset*2+5,1,'#0c1229')
      if(y%8===0)rect(90-offset,48+y,1,1,'#6deade')
    }
    rect(90,34,1,16,'#141537');rect(89,33,3,2,'#ff9f78')
    rect(86,46,9,2,'#ff9f78');rect(84,57,13,2,'#5de1cf')
  }
  for(let y=0;y<h;y+=2)rect(0,y,w,1,'#0a081421')
}
// The dashboard has a separate two-dimensional illustration of the host beacon.
// Draw straight lines one pixel at a time to keep the diagonal edges crisp.
function beacon(c){
  const g=c.getContext('2d')
  function rect(x,y,w,h,color){g.fillStyle=color;g.fillRect(Math.round(x),Math.round(y),w,h)}
  function line(x,y,X,Y,color){
    const n=Math.max(Math.abs(X-x),Math.abs(Y-y))
    for(let i=0;i<=n;i++)rect(x+(X-x)*i/n,y+(Y-y)*i/n,1,1,color)
  }
  const mint='#75ffed',ice='#defffa',purple='#ae97ff'
  for(let i=0;i<76;i++){
    const x=(i*73+15)%179,y=(i*i*11+29)%69
    if(i%18===0){rect(x-2,y,5,1,'#5f74cd');rect(x,y-2,1,5,'#5f74cd')}
    rect(x,y,1,1,[purple,mint,'#5373ae','#536294'][i%4])
  }
  for(const x of [18,44,157])for(let j=0;j<10;j++)rect(x-j*2,7+x%23+j,2,1,'rgba(119,223,255,'+(0.92-j*.089)+')')
  for(let x=-72;x<284;x+=27)line(102,44,x,88,'#1e3760')
  for(const y of [50,54,60,69,82])rect(0,y,180,1,'#1d365b')
  function ring(y,w,h,color,fill=false,gap=0){
    for(let j=-h;j<=h;j++){
      const edge=i=>Math.round(w*Math.sqrt(1-(i/h)**2))
      const dx=edge(j),n=fill?dx+1:Math.max(1,dx-edge(Math.min(h,Math.abs(j)+1)))
      if(gap&&Math.abs(j)<gap)continue
      rect(109-dx,y+j,n,1,color);rect(110+dx-n,y+j,n,1,color)
    }
  }
  for(let i=0;i<3;i++)ring(34,36+i*5,28+i*4,['#23476a','#21416c','#283564'][i],false,6)
  for(const [x,y,dx,dy] of [[145,8,171,16],[146,48,176,39],[74,13,42,6],[68,38,24,31],[57,63,3,52],[151,71,179,64]]){
    const angle=dx>x?1:-1,k=x+angle*9
    line(x,y,k,y,'#5073b1');line(k,y,k+angle*Math.abs(dy-y),dy,'#5073b1');line(k+angle*Math.abs(dy-y),dy,dx,dy,'#5073b1')
    rect(x-1,y-1,3,3,'#5393cc');rect(dx-1,dy-1,3,3,dy>32?mint:purple)
  }
  ring(69,57,16,'#4469bf',false,3);ring(69,53,14,'#487ea6',false,2)
  ring(69,61,18,'#577bd1',false,15)
  for(let j=0;j<4;j++)ring(75-j,40,9,'#080e24',true)
  for(let j=0;j<6;j++)ring(72-j,43,10,['#38499d','#283776','#181f50','#181f50','#353a83','#515cac'][j],true)
  for(const [x,w] of [[70,5],[78,2],[88,8],[98,20],[120,8],[133,4],[141,6]])rect(x,80-Math.round((x+w/2-109)**2/150),w,1,mint)
  ring(66,43,10,'#8e91ef');ring(66,37,8,'#13295b',true);ring(66,34,7,'#6af8ff')
  ring(66,29,6,'#4585c4');ring(66,22,4,'#166a86',true);ring(66,14,2,'#45c7d7',true)
  for(let i=0;i<29;i++){
    const x=81+i*2,y=37+(i*3%23)
    rect(x,y,1,67-y,'#6effee24')
    if(i%4===0)rect(x,y,1,2,ice)
  }
  for(let j=0;j<3;j++){
    rect(102+j*6,55,3,6+j%2*4,'#167eb3');rect(103+j*6,54,1,7+j%2*4,ice)
  }
  for(const [x,y] of [[64,24],[157,28],[86,6],[138,16],[74,48],[140,56]]){
    rect(x-2,y,5,1,mint);rect(x,y-2,1,5,mint);rect(x,y,1,1,ice)
  }
}
export function scene(type){
  const box=document.createElement('div')
  box.setAttribute('aria-hidden','true')
  box.className='scene '+type
  const sky=document.createElement('canvas')
  sky.width=type==='beacon'?180:type==='rail'?112:type==='wide'?480:240
  sky.height=type==='beacon'?88:type==='rail'?134:90
  if(type==='beacon')beacon(sky)
  else city(sky)
  box.append(sky)
  if(type!=='rail'){
    const bot=document.createElement('canvas')
    bot.className='bot'
    bot.width=31;bot.height=34;robot(bot);box.append(bot)
  }
  return box
}
export function art(){
  document.querySelectorAll('i[data-icon]').forEach(i=>icon(i.dataset.icon,i))
  document.querySelectorAll('.wordmark').forEach(logo)
  document.querySelectorAll('[data-scene]').forEach(b=>b.prepend(scene(b.dataset.scene)))
}

// Local sprites. No remote favicon service receives the user's bookmarks.
export const tones=[
  ['#61f8e0','#169fad','#275683'],['#b59aff','#7964e0','#483a8d'],
  ['#ffcd72','#ef8260','#a34860'],['#76c7ff','#5787ed','#344897'],
  ['#ff92c9','#d85499','#883976'],['#bcf88d','#55c89d','#226e74']
]
export function tileArt(kind,tone=0){
  const c=document.createElement('canvas'),g=c.getContext('2d')
  c.width=30;c.height=24;c.setAttribute('aria-hidden','true')
  const [a,b,d]=tones[tone],ink='#0a1232',w='#ecfffd',y='#ffbc61',ice='#5bffef'
  const r=(x,t,width,height,color=a)=>{g.fillStyle=color;g.fillRect(x,t,width,height)}
  function box(x,t,width,height){
    r(x,t+1,width,height-2,d);r(x+1,t,width-2,height,d)
    r(x+1,t,width-2,height-2,b);r(x+1,t,width-2,2,a)
    r(x,t+2,2,height-4,a);r(x+2,t,4,1,w)
  }
  function screen(){
    box(2,2,26,19)
    r(5,5,20,12,ink);r(6,6,18,1,d)
    r(11,21,8,1,b);r(8,22,14,1,a)
    r(21,18,3,1,ice)
  }
  switch(kind){
    case 'graph':
      screen()
      ;[3,6,4,7,9].forEach((h,i)=>r(7+i*3,16-h,2,h,i%2?y:a))
      r(21,7,2,2,w)
      break
    case 'coin':
      r(10,3,10,19,d);r(7,5,16,15,b);r(5,8,20,9,b)
      r(10,2,10,18,a);r(7,4,16,14,a);r(5,7,20,8,a)
      r(10,4,10,14,b);r(8,6,14,10,b);r(11,2,6,1,w)
      r(11,7,8,2,w);r(11,8,2,3,w);r(11,10,8,2,w);r(17,11,2,3,w);r(11,13,8,2,w);r(14,5,2,12,w)
      break
    case 'sound':
      for(let i=0;i<4;i++){
        r(3+i*2,10-i*2,3,6-i,a);r(24-i*2,10-i*2,3,6-i,a)
      }
      r(10,2,10,3);r(11,2,5,1,w)
      box(2,12,7,10);box(21,12,7,10)
      r(6,12,3,8,a);r(21,12,3,8,a)
      ;[2,6,12,5,8].forEach((h,i)=>r(10+i*2,15-h/2|0,1,h,i===2?w:a))
      break
    case 'house':
      r(5,11,20,11,b);r(6,12,16,9,a);r(20,4,4,7,d);r(20,3,4,2,a)
      for(let i=0;i<10;i++){
        const width=2+2*i
        r(14-i,2+i,width,3,d);r(14-i,2+i,2,2,w);r(14+i,2+i,2,2,a)
      }
      r(12,14,6,8,d);r(13,15,4,7,ink);r(7,14,3,4,y);r(20,14,3,4,y)
      r(3,21,8,2,d);r(19,21,8,2,d);r(10,22,10,1,w)
      break
    case 'photo':
      box(6,1,22,17);r(9,4,16,10,ink);r(2,5,22,17,ink)
      box(1,6,22,17);r(3,8,18,11,d);r(15,9,3,3,y)
      for(let i=0;i<7;i++){r(9-i,12+i,1+2*i,1,a);if(i<3)r(9-i,12+i,1+2*i,1,w)}
      for(let i=0;i<4;i++)r(16-i,15+i,1+2*i,1,b)
      break
    case 'city':
      for(const [x,t,n] of [[10,5,9],[2,11,8],[19,9,9]]){
        box(x,t,n,22-t)
        for(let i=0;i<3;i++)for(let j=0;j<4;j++){
          if(t+3+j*3<21)r(x+1+i*2,t+3+j*3,1,2,(i+j)%3?w:ink)
        }
      }
      r(13,1,2,4);r(13,0,2,1,w);r(1,21,28,2,d)
      break
    case 'video':
      box(2,8,26,14);r(4,10,22,10,ink)
      for(let i=0;i<6;i++){r(2+i*4,5-(i>>1),4,4,a);r(2+i*4,5-(i>>1),2,4,d)}
      for(let i=0;i<5;i++)r(13+i,11+Math.floor(i*.8),1,9-Math.floor(i*.8)*2,w)
      break
    case 'shirt':
      r(10,2,10,4,d);r(12,2,6,2,ink)
      for(let i=0;i<6;i++)r(7-i,3+i,16+2*i,5,b)
      r(8,7,14,15);r(7,20,16,3,d);r(9,20,12,1,w)
      r(12,4,6,2,d);r(11,3,1,2,d);r(18,3,1,2,d)
      r(16,9,4,4,b);r(16,9,4,1,w)
      r(2,12,5,2);r(23,12,5,2)
      break
    case 'folder':
      box(2,4,12,8);box(2,7,25,14)
      r(5,9,18,5,w);r(5,11,16,2,b)
      box(4,12,24,10);r(18,16,6,2,d)
      break
    case 'globe':
      for(let i=-10;i<=10;i++){
        const x=Math.round(Math.sqrt(108-i*i)),k=Math.round(x/2)
        r(15-x,11+i,1+2*x,1,d)
        for(const dx of [-x,-k,k,x])r(14+dx,11+i,2,1,a)
        if(i%5===0)r(15-x,11+i,1+2*x,1,a)
      }
      r(12,1,6,1,w);r(19,14,1,7,w);r(20,15,2,4,w);r(22,16,2,2,w);r(21,19,2,3,w)
      break
    case 'github':
      r(5,3,4,9);r(21,3,4,9);r(9,5,12,12);r(4,7,22,8);r(6,15,18,2)
      r(7,10,16,5,ink);r(10,10,2,3,w);r(18,10,2,3,w);r(12,17,6,6)
      r(5,17,2,2);r(7,19,6,2)
      break
    case 'bot':
      robotSprite(g);break
    default:
      screen()
      for(let i=0;i<4;i++){r(8+i,8+i,2,1,w);r(8+i,14-i,2,1,w)}
      r(14,13,6,2,a)
  }
  return c
}
function robotSprite(g){
  const c=document.createElement('canvas');c.width=31;c.height=34;robot(c)
  g.imageSmoothingEnabled=false;g.drawImage(c,0,0,31,25,0,0,30,24)
}
