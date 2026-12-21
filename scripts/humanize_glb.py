#!/usr/bin/env python3
"""Humanize a BoneDry walker GLB: remove the biped tail stick and add
per-body-part vertex colours (the exporter emits one flat 'character_clay'
material, so the whole figure is one colour).

Usage: humanize_glb.py <in.glb> <out.glb> <palette>
Palettes: casual / heavy / brisk (shirt, trousers, skin, shoe).

Removal rule: vertices whose dominant skin weight is tail_1 or tail_2
(joint slots 14/15 in the skins.joints list) — 224 verts in the standard
biped. Triangles touching a removed vertex are dropped, leaving a small
hole in the back of the pelvis capsule, which is barely visible from the
front/side. Vertex colours are assigned by dominant joint:
head -> skin, chest/spine/upper arms -> shirt, pelvis/thighs/shins ->
trousers, forearms -> skin, feet -> shoe.
"""
import json, struct, sys
from array import array

JOINT_NAMES = ['pelvis', 'spine', 'chest', 'head', 'thigh_L', 'shin_L',
               'foot_L', 'thigh_R', 'shin_R', 'foot_R', 'upper_arm_L',
               'forearm_L', 'upper_arm_R', 'forearm_R', 'tail_1', 'tail_2']
PALETTES = {
    # shirt, trousers, skin, shoe
    'casual': ((0.30, 0.44, 0.66), (0.18, 0.20, 0.28), (0.85, 0.62, 0.42), (0.12, 0.11, 0.10)),
    'heavy':  ((0.48, 0.22, 0.18), (0.16, 0.14, 0.12), (0.80, 0.55, 0.38), (0.10, 0.09, 0.08)),
    'brisk':  ((0.22, 0.48, 0.42), (0.14, 0.20, 0.30), (0.88, 0.64, 0.44), (0.80, 0.80, 0.76)),
}

def part_color(joint, pal):
    shirt, trousers, skin, shoe = pal
    if joint == 'head' or joint in ('forearm_L', 'forearm_R'):
        return skin
    if joint in ('chest', 'spine', 'upper_arm_L', 'upper_arm_R'):
        return shirt
    if joint in ('foot_L', 'foot_R'):
        return shoe
    return trousers  # pelvis, thighs, shins

def main():
    src, dst, palette = sys.argv[1], sys.argv[2], sys.argv[3]
    pal = PALETTES[palette]
    data = open(src, 'rb').read()
    jlen = struct.unpack('<I', data[12:16])[0]
    gltf = json.loads(data[20:20 + jlen])
    off = 20 + jlen
    blen = struct.unpack('<I', data[off:off + 4])[0]
    blob = bytearray(data[off + 8:off + 8 + blen])

    def bv_slice(idx):
        bv = gltf['bufferViews'][idx]
        s = bv.get('byteOffset', 0)
        return blob[s:s + bv['byteLength']]

    prim = gltf['meshes'][0]['primitives'][0]
    def acc(ai):
        a = gltf['accessors'][ai]
        bv = gltf['bufferViews'][a['bufferView']]
        return a, bv
    # read POSITION / JOINTS_0 / WEIGHTS_0 / NORMAL / indices
    pos = array('f'); pos.frombytes(bv_slice(prim['attributes']['POSITION']))
    joints = array('H'); joints.frombytes(bv_slice(prim['attributes']['JOINTS_0']))
    weights = array('f'); weights.frombytes(bv_slice(prim['attributes']['WEIGHTS_0']))
    norm = array('f'); norm.frombytes(bv_slice(prim['attributes']['NORMAL']))
    idx_acc, idx_bv = acc(prim['indices'])
    indices = array('I' if idx_acc['componentType'] == 5125 else 'H')
    indices.frombytes(blob[idx_bv.get('byteOffset', 0):
                           idx_bv.get('byteOffset', 0) + idx_bv['byteLength']])
    n = len(pos) // 3

    keep = []
    colors = array('f')
    for i in range(n):
        k = max(range(4), key=lambda t: weights[i * 4 + t])
        jv = joints[i * 4 + k]
        if jv >= 14:  # tail_1 / tail_2
            continue
        keep.append(i)
        colors.extend(part_color(JOINT_NAMES[jv], pal))
    remap = {old: new for new, old in enumerate(keep)}
    new_indices = array(indices.typecode)
    for t in range(0, len(indices) - 2, 3):
        tri = indices[t:t + 3]
        if all(v in remap for v in tri):
            new_indices.extend(remap[v] for v in tri)

    def pack(arr, fmt, count, typ, maxv=None, minv=None):
        raw = arr.tobytes()
        # align to 4
        pad = (-len(raw)) % 4
        bv_idx = len(gltf['bufferViews'])
        gltf['bufferViews'].append({'buffer': 0, 'byteLength': len(raw) + pad,
                                    'byteOffset': len(blob)})
        blob.extend(raw); blob.extend(b'\x00' * pad)
        a = {'bufferView': bv_idx, 'componentType': fmt, 'count': count,
             'type': typ}
        if maxv is not None:
            a['max'] = maxv; a['min'] = minv
        gltf['accessors'].append(a)
        return len(gltf['accessors']) - 1

    new_pos = array('f'); new_norm = array('f')
    new_joints = array('H'); new_weights = array('f')
    for old in keep:
        new_pos.extend(pos[old * 3:old * 3 + 3])
        new_norm.extend(norm[old * 3:old * 3 + 3])
        new_joints.extend(joints[old * 4:old * 4 + 4])
        new_weights.extend(weights[old * 4:old * 4 + 4])
    pos_ai = pack(new_pos, 5126, len(keep), 'VEC3',
                  maxv=[max(new_pos[i::3]), max(new_pos[1::3]), max(new_pos[2::3])],
                  minv=[min(new_pos[i::3]), min(new_pos[1::3]), min(new_pos[2::3])])
    nrm_ai = pack(new_norm, 5126, len(keep), 'VEC3')
    jnt_ai = pack(new_joints, 5123, len(keep), 'VEC4')
    wgt_ai = pack(new_weights, 5126, len(keep), 'VEC4')
    col_ai = pack(colors, 5126, len(keep), 'VEC3')
    idx_fmt = 5125 if len(keep) > 65535 else 5123
    idx_arr = array('I' if idx_fmt == 5125 else 'H', new_indices)
    idx_ai = pack(idx_arr, idx_fmt, len(idx_arr), 'SCALAR', maxv=[max(idx_arr)], minv=[0])

    prim['attributes'] = {'POSITION': pos_ai, 'NORMAL': nrm_ai,
                          'JOINTS_0': jnt_ai, 'WEIGHTS_0': wgt_ai,
                          'COLOR_0': col_ai}
    prim['indices'] = idx_ai
    gltf['buffers'][0]['byteLength'] = len(blob)
    mat = gltf['materials'][0]
    mat['name'] = 'walker_vertexcolors'
    mat['pbrMetallicRoughness'] = {'baseColorFactor': [1.0, 1.0, 1.0, 1.0],
                                   'metallicFactor': 0.0, 'roughnessFactor': 0.8}
    mat['vertexColors'] = True

    jbytes = json.dumps(gltf).encode()
    jbytes += b' ' * ((-len(jbytes)) % 4)
    binbytes = bytes(blob)
    binbytes += b'\x00' * ((-len(binbytes)) % 4)
    out = bytearray()
    out += b'glTF'
    out += struct.pack('<II', 2, 12 + 8 + len(jbytes) + 8 + len(binbytes))
    out += struct.pack('<I', len(jbytes)) + b'JSON'
    out += jbytes
    out += struct.pack('<I', len(binbytes)) + b'BIN\x00'
    out += binbytes
    open(dst, 'wb').write(out)
    print(f'{src} -> {dst}: {n} verts, removed {n - len(keep)} tail verts, '
          f'{len(new_indices) // 3} triangles')

if __name__ == '__main__':
    main()
