# SPDX-License-Identifier: CERN-OHL-S-2.0
# Copyright Pixro contributors. This source describes the enclosure only.
"""Generate a screwless case from board clearances. All measurements in mm."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import json
import numpy as np
import manifold3d as m
import trimesh
from shapely.geometry import box, Point, Polygon
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

OUT = Path(__file__).resolve().parent
# USB on the right, viewed from the front. PCB underside at assembly Z=0.
PCB = (51.5, 25.2)
CLEARANCE = .35
LIP = 1.45
GAP = .16             # radial slip clearance, tune to printer
RIB = .21             # local interference = RIB - GAP
ENGAGEMENT = 2.0
BUTTON_X = 22.37
BUTTON_Y = 8.25
BUTTON_GAP = .25
USB_WIDTH = 13.6
BOARD_Z = 1.22        # clearance for nominal 1.01 mm PCB
FRONT_Z = 5.7
REAR_Z = 5.8
SKIN = 1.6
INK = .4
X, Y = (v / 2 + CLEARANCE for v in PCB)
J = LIP + GAP
W, H = X + J + 1.55, Y + J + 1.55


def rounded(x, y, r):
    return box(-x+r, -y+r, x-r, y-r).buffer(r, quad_segs=10)


def solid(shape, start, end):
    paths = []
    for poly in getattr(shape, 'geoms', [shape]):
        poly = orient(poly, 1)
        paths.extend(list(r.coords)[:-1] for r in [poly.exterior, *poly.interiors])
    return m.Manifold.extrude(m.CrossSection(paths), end-start).translate((0, 0, start))


def shell(front):
    # Local Z measures from the outside face towards the joint on both halves.
    z = FRONT_Z if front else REAR_Z
    inset = J if front else 0
    outer = rounded(W, H, 3.7)
    inner = rounded(X+inset, Y+inset, .65+inset)
    body = solid(outer, 0, z) - solid(inner, SKIN, z+1)
    if not front:
        tongue = rounded(X+LIP, Y+LIP, .65+LIP).difference(inner)
        # Four short retention ribs with round lead-ins in the XY plane.
        for x in (-16, 16):
            for sign in (-1, 1):
                tongue = tongue.union(Point(x, sign*(Y+LIP+RIB-.65)).buffer(.65))
        body += solid(tongue, z-.1, z+ENGAGEMENT)
    # PCB edge rests, away from the display, reset and connector.
    for x in (-13, 6):
        for sign in (-1, 1):
            y = sign * (Y-1.3)
            body += solid(box(x-2, y, x+2, sign*(Y-.15 if front else Y+.08)), SKIN-.1, z-(BOARD_Z if front else 0))
    # Split USB opening and reset access on both sides for board revisions.
    body -= solid(box(X-2, -USB_WIDTH/2, W+1, USB_WIDTH/2), SKIN, z+3)
    for sign in (-1, 1):
        body -= solid(box(10, sign*(Y-2), 17, sign*(H+1)), SKIN+.3, z+3)
    if front:
        body -= solid(box(-18.8, -8.5, 12.9, 8.5), -1, SKIN+1)
        for y in (-BUTTON_Y, BUTTON_Y):
            body -= solid(Point(BUTTON_X, y).buffer(2.45+BUTTON_GAP), -1, SKIN+1)
        art = [Polygon([(-21,10), (6,10), (8.2,12.2), (15,12.2),
                        (13.5,13.7), (7.5,13.7), (5.3,11.5), (-22.5,11.5)]),
               Polygon([(-5,-13.3), (12.5,-13.3), (16.5,-9.3), (17,-9.3),
                        (17,-7.6), (15.8,-7.6), (11.8,-11.6), (-3.3,-11.6)])]
        for x in (-23,-20.5,-18):
            art.append(Polygon([(x,-13),(x+1.3,-13),(x+3,-10),(x+1.7,-10)]))
    else:
        face = rounded(5.5, 3.55, 1.3)
        robot = face.difference(face.buffer(-.9)).union(box(-.5,3,.5,5))
        robot = robot.union(Point(0,5).buffer(.86))
        for x in (-2,2):
            robot = robot.union(box(x-.65,-.82,x+.65,.82))
        body -= solid(robot, -.1, INK)
        art = [Polygon([(-25,-4),(-17,-12),(5,-12),(3,-10),(-16,-10),(-22,-4)]),
               Polygon([(7,12),(19,12),(25,6),(25,3),(18,10),(9,10)])]
    paint = solid(unary_union(art), 0, INK)
    assert abs((body ^ paint).volume()-paint.volume()) < 1e-5, front
    return body-paint, paint


def key():
    # Print the retaining flange on the bed. The stem points out of the lid.
    return solid(Point(0,0).buffer(3.35), 0, .8) + solid(Point(0,0).buffer(2.45), .7, 3.0)


def mesh(part):
    raw = part.to_mesh()
    obj = trimesh.Trimesh(np.asarray(raw.vert_properties)[:, :3], np.asarray(raw.tri_verts), process=False)
    assert obj.is_volume and obj.is_watertight and obj.is_winding_consistent
    return obj


def export():
    lid, base = shell(True), shell(False)
    # Flip Y for a face-down print with the USB port on the right.
    groups = [('Front', [p.mirror((0,1,0)) for p in lid], 60, 40),
              ('Rear', base, 60, 82), ('Top', [key()], 44, 110), ('Bottom', [key()], 76, 110)]
    assert len(lid[0].decompose()) == len(base[0].decompose()) == 1
    # The four press ribs are intentionally oversized. Check the nominal fit separately.
    overlap = lid[0].mirror((0,0,1)).translate((0,0,FRONT_Z)) ^ base[0].translate((0,0,-REAR_Z))
    assert overlap.volume() < 1.0, overlap.volume()
    resources, items, settings = [], [], []
    for i,(name, parts, x, y) in enumerate(groups, 1):
        components, config = [], []
        for k,part in enumerate(parts):
            obj = mesh(part)
            uid = 10*i+k
            label = name + (' Mint' if k else '')
            vertices = ''.join('<vertex x="%.9g" y="%.9g" z="%.9g"/>' % tuple(v) for v in obj.vertices)
            faces = ''.join('<triangle v1="%d" v2="%d" v3="%d"/>' % tuple(f) for f in obj.faces)
            resources.append(f'<object id="{uid}" type="model" name="{label}" pid="99" pindex="{k}"><mesh><vertices>{vertices}</vertices><triangles>{faces}</triangles></mesh></object>')
            components.append(f'<component objectid="{uid}"/>')
            config.append(f'<part id="{uid}" subtype="normal_part"><metadata key="name" value="{label}"/><metadata key="extruder" value="{k+1}"/></part>')
        resources.append(f'<object id="{i}" type="model" name="{name}"><components>{"".join(components)}</components></object>')
        items.append(f'<item objectid="{i}" transform="1 0 0 0 1 0 0 0 1 {x} {y} 0"/>')
        settings.append(f'<object id="{i}"><metadata key="name" value="{name}"/><metadata key="extruder" value="1"/>{"".join(config)}</object>')
    path = OUT/'Pixro-Press-01.3mf'
    with ZipFile(path, 'w', ZIP_DEFLATED) as archive:
        archive.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Default Extension="config" ContentType="application/octet-stream"/></Types>')
        archive.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
        archive.writestr('3D/3dmodel.model',f'<model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" unit="millimeter" xml:lang="en-US"><metadata name="Title">Pixro Press 01</metadata><metadata name="License">CERN-OHL-S-2.0</metadata><resources><basematerials id="99"><base name="Graphite" displaycolor="#25272A"/><base name="Mint" displaycolor="#62FAD5"/></basematerials>{"".join(resources)}</resources><build>{"".join(items)}</build></model>')
        archive.writestr('Metadata/model_settings.config', '<config>'+''.join(settings)+'</config>')
        archive.writestr('Metadata/project_settings.config', json.dumps({'filament_colour':['#25272A','#62FAD5']}))
    scene = trimesh.load_scene(path)
    assert len(scene.geometry)==6 and all(g.is_volume for g in scene.geometry.values())
    print(f'{path.name}: {2*W:.2f} x {2*H:.2f} x {FRONT_Z+REAR_Z:.2f} mm, rib overlap {overlap.volume():.3f} mm3')


if __name__ == '__main__':
    export()
