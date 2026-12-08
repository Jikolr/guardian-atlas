"""Check that exported artwork still refers to the exact source map placements.

Run after the extraction/render/finish pipeline. The optional snapshot check also
re-reads every native character payload and compares the source bytes' hashes.
"""
import argparse, collections, hashlib, json, math, struct
from pathlib import Path
from export_map_entities import DATA, OUT, BUILD, read, parse_character, apk_assets, snapshot_identity
from snapshot_formats import parse_map


def validate(snapshot=None):
    index=read(OUT/'index.json.gz')
    plain_index=BUILD/'index.json'
    if plain_index.exists():
        assert index==read(plain_index), 'Public and build-cache manifests differ'
    ready={r['name'] for r in read(DATA/'visual/maps.json') if r['status']=='ready'}
    assert set(index['maps'])==ready, 'Placement map index differs from current ready maps'
    hashes={};native=collections.Counter()
    if snapshot:
        identity=snapshot_identity(snapshot);apk=apk_assets(snapshot)
        assert index['snapshotVersion']==identity['version'] and index['package']==identity['package']
        roots=[snapshot/'phone/decoded/files/AssetBundles/Android',apk/'AssetBundles/Android']
    def file_hash(path):
        if path not in hashes:hashes[path]=hashlib.sha256(path.read_bytes()).hexdigest()
        return hashes[path]
    graphics=index['graphics'];totals=collections.Counter();categories=collections.Counter();used=set();reasons=collections.Counter()
    for key,g in graphics.items():
        if snapshot:
            paths=[root/g['sourceBundle'] for root in roots if (root/g['sourceBundle']).is_file()]
            assert paths and file_hash(paths[0])==g['sourceSha256'],(key,'Frame source hash mismatch')
            for name,digest in g.get('dependencySha256',{}).items():
                assert any((root/name).is_file() and file_hash(root/name)==digest for root in roots),(key,'Dependency mismatch',name)
        f=(OUT/g['image']).resolve()
        assert f.is_relative_to(OUT.resolve()), (key,'Image path escapes output directory')
        with f.open('rb') as stream:header=stream.read(24)
        assert header[:8]==b'\x89PNG\r\n\x1a\n', (key,'Not a PNG')
        assert struct.unpack('>II',header[16:24])==(g['width'],g['height']), (key,'Wrong image dimensions')
        assert all(math.isfinite(g[k]) and g[k]>0 for k in ['worldWidth','worldHeight']), (key,'Invalid world bounds')
        assert len(g['anchor'])==2 and all(math.isfinite(v) for v in g['anchor']), (key,'Invalid origin')
    for name,entry in index['maps'].items():
        data=read(OUT/entry['path']);m=read(DATA/'visual/maps'/(name+'.json.gz'))
        assert data['name']==name
        assert data['sourceMapSha256']==m['sha256'], (name,'Source map hash mismatch')
        if snapshot:
            source=snapshot/'phone/decoded/files/Tilemaps'/(name+'.bytes')
            if not source.exists():source=apk/'Tilemaps'/(name+'.bytes')
            assert hashlib.sha256(source.read_bytes()).hexdigest()==data['sourceMapSha256'], (name,'Snapshot bytes changed')
            for layer in parse_map(source)['layers']:
                for prop in layer.get('properties',[]):
                    if prop['component'].startswith('Tilemaps.CharacterPlaceholder'):
                        decoded=parse_character(bytes.fromhex(prop['hex']));native[decoded['version']]+=1
        ids=set()
        for p in data['placements']+data['unresolved']:
            ident=p['id'];assert ident not in ids,(name,ident,'Duplicate placement');ids.add(ident)
            parts=ident.split(':');marker=parts[0]=='m';li,ei=map(int,parts[1:] if marker else parts)
            source=m['layers'][li]['events' if marker else 'tiles'][ei]
            if 'graphic' in p:
                assert p['graphic'] in graphics,(name,ident,'Missing graphic');used.add(p['graphic']);categories[p['category']]+=1
                if not marker:assert source['name']==p['source']['tile'],(name,ident,'Collectible changed')
            else:
                reason=p['reason'];reasons[reason.split(' for ')[0]]+=1
        s=data['summary'];assert s['rendered']==len(data['placements']);assert s['unresolved']==len(data['unresolved'])
        assert s['inactive']==sum(p.get('inactive',False) for p in data['placements'])
        assert all(entry[k]==s[k] for k in s),(name,'Index counts disagree');totals.update(s)
    assert dict(totals)==index['summary'],'Global counts disagree'
    assert used==set(graphics),'Unused or missing graphic definitions'
    checks=['Map SHA-256 and placement index continuity','All PNG dimensions, origins and positive world bounds','No duplicate placement IDs or missing/unused artwork','All per-map and global totals']
    if snapshot:checks.extend(['Source bundle and dependency hashes for every frame','Native CharacterPlaceholder payload fully consumed'])
    return {'maps':len(index['maps']),'graphics':len(graphics),'summary':dict(totals),'categories':dict(categories),'unresolvedReasons':dict(reasons),'nativePayloads':sum(native.values()),'nativeVersions':dict(native),'checks':checks}


if __name__=='__main__':
    ap=argparse.ArgumentParser();ap.add_argument('--snapshot',type=Path);ap.add_argument('--output',type=Path);args=ap.parse_args();result=validate(args.snapshot)
    if args.output:args.output.write_text(json.dumps(result,indent=2),encoding='utf8')
    print(json.dumps(result,indent=2))
