"""Generate PakSAP's original faceted speech-kite artwork at launcher sizes.
Requires Pillow. All paths are drawn here so the raster icons remain reproducible.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageChops

ROOT = Path(__file__).resolve().parent.parent
S = 3
N = 512 * S

def path(start, *segments):
    points = [start]
    for segment in segments:
        if len(segment) == 2:
            points.append(segment)
        else:
            x0, y0 = points[-1]
            x1, y1, x2, y2, x3, y3 = segment
            for i in range(1, 33):
                t = i / 32
                u = 1 - t
                points.append((u**3*x0+3*u*u*t*x1+3*u*t*t*x2+t**3*x3,
                               u**3*y0+3*u*u*t*y1+3*u*t*t*y2+t**3*y3))
    return [(round(x*S), round(y*S)) for x,y in points]

def mask(points):
    layer = Image.new('L', (N, N))
    ImageDraw.Draw(layer).polygon(points, fill=255)
    return layer

def gradient(stops, alpha):
    image = Image.new('RGBA',(N,N))
    draw = ImageDraw.Draw(image)
    for y in range(N):
        t = y / (N-1)
        for (a,c),(b,d) in zip(stops,stops[1:]):
            if a <= t <= b:
                u = (t-a)/(b-a)
                color = tuple(round(c[i]+(d[i]-c[i])*u) for i in range(3))
                break
        draw.line((0,y,N,y), fill=(*color,255))
    image.putalpha(alpha)
    return image

outer = mask(path((256,24), (433,119), (452,132,466,155,466,180),
                  (466,300), (466,326,452,346,430,358),
                  (310,423), (256,484), (232,432),
                  (82,349), (60,337,46,315,46,290),
                  (46,180), (46,154,61,132,84,120), (256,24)))
inner = mask(path((256,35), (428,129), (447,141,455,158,455,180),
                  (455,298), (455,319,444,336,423,347),
                  (303,412), (259,463), (241,424),
                  (88,339), (68,329,57,312,57,290),
                  (57,180), (57,159,69,140,90,129),(256,35)))
mark = gradient([(0,(174,226,255)),(.47,(50,147,250)),(1,(28,74,162))], outer)
mark.alpha_composite(gradient([(0,(64,143,255)),(.45,(28,77,190)),(1,(8,30,90))], inner))
facet = mask(path((256,35),(428,129),(447,141,455,158,455,180),(455,298),
                 (455,319,444,336,423,347),(303,412),(259,463),
                 (279,290),(256,35)))
facet = ImageChops.multiply(inner,facet)
mark.alpha_composite(gradient([(0,(61,193,255)),(.55,(29,96,216)),(1,(12,55,149))], facet))
# Custom P monogram: a tilted, open-ended stem and generous bowl.
p = mask(path((144,153),(283,153),(346,153,385,190,385,243),
              (385,298,342,337,280,337),(222,337),(180,386),
              (180,227),(239,227),(239,279),(280,279),
              (307,279,324,264,324,243),(324,223,307,211,280,211),
              (144,211),(144,153)))
mark.alpha_composite(gradient([(0,(255,255,255)),(.53,(247,253,255)),(1,(169,227,255))], p))
# A small paired-device connection cut, part of the silhouette rather than a flag.
accent = mask(path((144,227),(165,227),(165,301),(144,325),(144,227)))
mark.alpha_composite(gradient([(0,(137,242,255)),(1,(48,182,254))],accent))
mark = mark.resize((512,512), Image.Resampling.LANCZOS)

def save(image, name, size):
    destination=ROOT/name
    destination.parent.mkdir(parents=True, exist_ok=True)
    image.resize((size,size),Image.Resampling.LANCZOS).save(destination,optimize=True)

def inset_mark(size):
    tile=Image.new('RGBA',(512,512),(0,0,0,0))
    m=mark.resize((size,size),Image.Resampling.LANCZOS)
    pos=(512-size)//2
    tile.alpha_composite(m,(pos,pos))
    return tile

save(mark,'public/paksap-icon-192.png',192)
save(mark,'public/paksap-icon-512.png',512)
# The system mask may be circular, squircle, etc. Keep the unique mark inside
# the standard central safe area, on a full dark-navy background.
maskable=Image.new('RGBA',(512,512),'#0B1936')
maskable.alpha_composite(inset_mark(366))
save(maskable.convert('RGB'),'public/paksap-maskable-512.png',512)
densities={'mdpi':(48,108),'hdpi':(72,162),'xhdpi':(96,216),'xxhdpi':(144,324),'xxxhdpi':(192,432)}
for density,(legacy,adaptive) in densities.items():
    base=f'android/app/src/main/res/mipmap-{density}'
    save(mark,base+'/ic_launcher.png',legacy)
    save(mark,base+'/ic_launcher_round.png',legacy)
    save(inset_mark(290),base+'/ic_launcher_foreground.png',adaptive)
mark.save(ROOT/'windows/Paksap.Desktop/paksap.ico',sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
