"""Local Docker capacity acceptance. Requires the backend stack and built worker image."""
import json, os, subprocess, sys, time
from pathlib import Path

os.chdir(Path(__file__).resolve().parent.parent)
def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout.strip()
existing = '--existing-stack' in sys.argv
names = ['streamtube-capacity-api', 'streamtube-capacity-worker', 'streamtube-capacity-redis']
samples = []
process = None
created = existing
try:
    if not existing:
        db_id = run('docker','compose','ps','-q','db')
        networks = json.loads(run('docker','inspect',db_id))[0]['NetworkSettings']['Networks']
        network = next(iter(networks))
        run('docker', 'compose', 'exec', '-T', 'db', 'createdb', '-U', 'streamtube', 'streamtube_capacity')
        created = True
        run('docker','compose','exec','-T','-e','DB_NAME=streamtube_capacity','nestjs-api','npm','run','migration:run')
        run('docker','run','-d','--name',names[2],'--network',network,'redis:7.4-alpine','redis-server','--appendonly','no')
        for name, service, tail in [(names[0],'nestjs-api',['node','dist/main.js']),(names[1],'video-worker',[])]:
            run('docker','compose','run','-d','--no-deps','--name',name,'-e','DB_NAME=streamtube_capacity','-e','REDIS_HOST='+names[2],service,*tail)
    command = ['docker','compose','run','--rm','--no-deps','--name','streamtube-capacity-client',
        '-v',str(Path.cwd())+':/home/node/app','-v','/home/node/app/node_modules',
        '-e','DB_NAME=streamtube_capacity','-e','REDIS_HOST='+names[2],'video-worker','node','test/check-video-capacity.cjs']
    # Measure the running API, excluding bootstrap/JIT from the RSS baseline.
    for attempt in range(60):
        try:
            run('docker','exec',names[0],'node','-e',
                "fetch('http://localhost:3000',{signal:AbortSignal.timeout(2000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))")
            break
        except subprocess.CalledProcessError:
            time.sleep(1)
    else:
        raise RuntimeError('API did not become ready')
    time.sleep(3)
    process = subprocess.Popen(command)
    while process.poll() is None:
        try:
            rss = run('docker','exec',names[0],'node','-e',
                "console.log(require('fs').readFileSync('/proc/1/status','utf8').match(/VmRSS:\\s+(\\d+)/)[1])")
            samples.append(int(rss)*1024)
        except (subprocess.CalledProcessError, ValueError):
            pass
        time.sleep(1)
    if process.returncode:
        raise RuntimeError('Capacity client failed')
    path=Path('test/capacity-result.local.json')
    data=json.loads(path.read_text())
    data['apiRssBaselineBytes']=samples[0]
    data['apiRssPeakBytes']=max(samples)
    data['apiRssGrowthBytes']=max(samples)-samples[0]
    data['memoryPassed']=data['apiRssGrowthBytes'] < 256*1024*1024
    data['memorySamples']=len(samples)
    path.write_text(json.dumps(data,indent=2)+'\n')
    print(json.dumps({k:v for k,v in data.items() if k not in ['baseline','during']},indent=2),flush=True)
    if not data['latencyPassed'] or not data['memoryPassed']:
        raise RuntimeError('Capacity acceptance threshold failed')
finally:
    if process and process.poll() is None:
        process.terminate()
    if created:
        for name in ['streamtube-capacity-client']+names:
            subprocess.run(['docker','rm','-f','-v',name],capture_output=True)
        subprocess.run(['docker','compose','exec','-T','db','dropdb','-U','streamtube','streamtube_capacity'],capture_output=True)
