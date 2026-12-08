"""Verify the website against independently decoded sources and historical link IDs."""
from pathlib import Path
import argparse,collections,gzip,hashlib,json,struct
from import_snapshot import asset_key

B=Path(__file__).resolve().parent;D=B/'dist/data'
def read(p):
    p=Path(p)
    if not p.exists():p=Path(str(p)+'.gz')
    raw=p.read_bytes()
    return json.loads(gzip.decompress(raw) if p.suffix=='.gz' else raw)
def canon(x):return json.dumps(x,sort_keys=True,ensure_ascii=False,separators=(',',':'))
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def verify(work,version):
    baseline=work/'website-import/baseline'
    identity=read(work/'website-import/snapshot-identity.json')
    assert identity['version']==version
    phone_inventory=read(work/'phone/reports/inventory.json')
    if isinstance(phone_inventory,dict):
        for field in ('package','version'):
            if field in phone_inventory:assert phone_inventory[field]==identity[field],field
    apk_assets=work/'apk/decoded'/identity['package']/'assets'
    summary=read(D/('update-'+version+'.json'))
    assert summary['package']==identity['package'] and summary['previousVersion']==read(baseline/'manifest.json')['heroes']['version']
    source=work/'phone/decoded/files/static_data';tables=work/'phone/tables/files/static_data'
    manifest=read(D/'manifest.json');checked=collections.Counter()
    for path in source.iterdir():
        if not path.is_file() or '-bin' in path.name or path.name.endswith('.etag'):continue
        with path.open('rb') as stream:header=stream.read(256).lstrip()
        if header.startswith((b'{',b'[')):assert 'static-'+path.name in manifest,path.name
    for key,m in manifest.items():
        rows=read(B/'dist'/m.get('url','data/'+key+'.json'))
        assert len(rows)==m['count'],key
        assert len({str(r['id']) for r in rows})==len(rows),key
        if m.get('snapshotStatus','').startswith('absent'):
            assert key.startswith('static-') and not (source/key.removeprefix('static-')).exists(),key
            checked['historical_tables']+=1
            continue
        assert m['version']==version,key
        if key.startswith('static-'):
            name=key.removeprefix('static-');obj=read(source/name)
            if isinstance(obj,list):
                assert collections.Counter(canon(r['fields']) for r in rows)==collections.Counter(canon(v if isinstance(v,dict) else {'Value':v}) for v in obj),key
            else:
                expected=[]
                for section,value in obj.items():
                    for i,item in enumerate(value if isinstance(value,list) else [value]):
                        # Some game records own a Position field. Preserve it;
                        # it legitimately overrides the synthetic list position.
                        expected.append({'Section':section,'Position':i,**(item if isinstance(item,dict) else {'Value':item})})
                assert collections.Counter(canon(r['fields']) for r in rows)==collections.Counter(canon(v) for v in expected),key
        else:
            name={'heroes':'heroes-bin','actions':'battleactions-bin','monsters':'monsters-bin','npcs':'npc-bin','text':'strings-bin-enUS'}[key]
            obj=read(tables/(name+'.json'));container=(source/name).read_bytes()
            assert container[:4]==b'k1ng'
            count=struct.unpack_from('<I',container,8)[0];assert count==len(rows)==len(obj)
            ids=[struct.unpack_from('<I',container,16+i*16)[0] for i in range(count)]
            assert {str(r['id']):r['fields'] for r in rows}=={str(i):v for i,v in zip(ids,obj)},key
        checked['tables']+=1;checked['table_records']+=len(rows)
    scripts=read(D/'research/scripts.json');byname={r['path'].replace('\\','/').casefold():r for r in scripts};chunks={}
    seen=set()
    for root,prefix in [(source.parent/'GameScript',''),(source.parent/'media/immediates','_immediates/'),(apk_assets/'GameScript','')]:
        for p in root.rglob('*.lua'):
            name=(prefix+p.relative_to(root).as_posix()).casefold()
            if name in seen:continue
            seen.add(name)
            row=byname[name];chunk=row['chunk']
            assert row['version']==version and row['snapshotStatus']=='present',name
            if chunk not in chunks:chunks[chunk]=read(D/'research/scripts'/f'{chunk}.json')
            assert chunks[chunk][row['id']].encode('utf8')==p.read_bytes(),name
            checked['scripts']+=1
    assert seen=={name for name,r in byname.items() if r['snapshotStatus']=='present'}
    prior=read(baseline/'research/scripts.json')
    for row in prior:assert byname[row['path'].replace('\\','/').casefold()]['id']==row['id'],row['path']
    checked['preserved_script_links']=len(prior)
    for table,field in [('static-battleactions','Name'),('static-projectiles','Name'),
                        ('static-battleais','Name'),('static-charactertreeconfig','OriginId'),
                        ('static-heroprofile','OriginId')]:
        old=read(baseline/'tables'/(table+'.json'))
        current=read(D/(table+'.json'))
        old_names=collections.Counter(r['fields'].get(field) for r in old)
        new_names=collections.Counter(r['fields'].get(field) for r in current)
        ids={r['fields'].get(field):r['id'] for r in current}
        for r in old:
            name=r['fields'].get(field)
            if name is not None and old_names[name]==new_names[name]==1:
                assert ids[name]==r['id'],(table,name,'Public record ID changed')
                checked['preserved_named_record_links']+=1
    comparison=read(work/'website-import/original-comparison.json')
    captured={r['path']:r['sha256'] for r in comparison['files']}
    bundles=read(D/'research/bundles.json')
    assert len({asset_key(r['path']) for r in bundles})==len(bundles),'Duplicate phone/APK bundle'
    for bundle in bundles:
        assert captured[bundle['path']]==bundle['sha256'],bundle['path']
    checked['current_bundles']=len(bundles)
    for name in ['assets','icons','records','record-media']:
        entries=read(D/'visual'/(name+'.json'))
        for r in entries.values() if isinstance(entries,dict) else entries:
            if 'bundle' in r:assert r['bundle'] in captured,r['bundle']
            for field in ['image','thumbnail']:
                if r.get(field):assert (D/'visual'/r[field]).is_file(),(name,r[field]);checked['image_references']+=1
    map_rows=read(D/'visual/maps.json')
    by_map={r['name']:r for r in map_rows}
    sources={p.stem:p for folder in (apk_assets/'Tilemaps',source.parent/'Tilemaps')
             for p in folder.glob('*.bytes') if '.partial.' not in p.name}
    for name,p in sources.items():
        assert name in by_map,name
        with p.open('rb') as stream:header=stream.read(8)
        if len(header)==8 and header[:4]==b'KONG' and 11<=struct.unpack_from('<i',header,4)[0]<=16:
            assert by_map[name]['status']=='ready',(name,'Supported map missing from viewer')
    for r in map_rows:
        if r['status']!='ready':continue
        payload=read(D/'visual/maps'/(r['name']+'.json'))
        p=work/'phone/decoded/files/Tilemaps'/(r['name']+'.bytes')
        if not p.exists():p=apk_assets/'Tilemaps'/(r['name']+'.bytes')
        assert p.exists(),r['name']
        assert digest(p)==payload['sha256'],r['name']
        assert payload['parsedBytes']==p.stat().st_size,r['name']
        checked['maps']+=1
    text={str(r['id']):r['fields']['Text'] for r in read(D/'text.json')}
    profiles=read(D/'characters.json.gz')
    for p in profiles:
        if p.get('biographyId') is not None:assert p['biography']==text[str(p['biographyId'])],p['internal']
    groups=collections.defaultdict(set)
    for hero in read(D/'heroes.json'):
        groups[hero['fields'].get('OriginId',hero['id'])].add(hero['id'])
    assert {p['id']:{v['id'] for v in p['variants']} for p in profiles}==groups,'Hero profile groups'
    checked['profiles']=len(profiles)
    orbital=read(D/'orbital-lift.json')
    for table,names in orbital['sourceLinks'].items():
        indexed={str(r['id']):r['fields'] for r in read(D/(table+'.json'))}
        field='Class' if table=='static-battlestyles' else 'Name'
        for name,ident in names.items():assert indexed[str(ident)].get(field)==name,(table,name,ident)
        checked['orbital_source_links']+=len(names)
    catalogs=[D/'file-catalog.json']
    pending=work/'packs/file-catalog.pending.json'
    if pending.exists():catalogs.append(pending)
    for current in catalogs:
        catalog=read(current);seen=set()
        for r in catalog['files']:
            key=r['section'],r['path'];assert key not in seen,(current,key);seen.add(key)
            if r.get('url') and not r['url'].startswith('http'):
                p=B/'dist'/r['url'];assert p.is_file(),(current,r['url'])
                assert p.stat().st_size==r['bytes'],(current,r['url'],r['bytes'],p.stat().st_size)
            if r.get('archive'):assert any(a['name']==r['archive'] for a in catalog['archives']),r['archive']
        checked['catalog_entries']+=len(seen)
    result=dict(version=version,status='passed',checks=dict(checked))
    (work/'website-verification.json').write_text(json.dumps(result,indent=2),encoding='utf8')
    print(json.dumps(result,indent=2))

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--work',type=Path,required=True);p.add_argument('--version',required=True);a=p.parse_args();verify(a.work,a.version)
