const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const { queryPublicAddress, parseMacNetworkProfile } = require('./network-details');

async function withServer(handler, check) {
    const server=http.createServer(handler);
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    try {await check(`http://127.0.0.1:${server.address().port}/`);}
    finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}

test('records a public IPv4 together with its actual local socket address',async()=>{
    await withServer((req,res)=>res.end('1.2.3.4\n'),async url=>{
        const result=await queryPublicAddress(url,4,{timeoutMs:2000});
        assert.equal(result.status,'ok');
        assert.equal(result.address,'1.2.3.4');
        assert.equal(result.localAddress,'127.0.0.1');
        assert.ok(result.checkedAt);
    });
});

test('does not accept private addresses or the wrong address family as a public IP',async()=>{
    for (const body of ['192.168.1.2','fe80::123','2606:4700:4700::1111','<html>login</html>']) {
        await withServer((req,res)=>res.end(body),async url=>{
            const result=await queryPublicAddress(url,4,{timeoutMs:2000});
            assert.equal(result.status,'unavailable');
            assert.equal(result.address,null);
        });
    }
});

test('accepts the domestic service JSON only when it contains a valid public IP',async()=>{
    for (const [body,expected] of [[{processedString:'1.2.3.4'},'1.2.3.4'],[{processedString:'192.168.1.5'},null],[{processedString:'1.2.3.4 (ISP)'},null],[{},null]]) {
        await withServer((req,res)=>res.end(JSON.stringify(body)),async url=>{
            assert.equal((await queryPublicAddress(url,4,{timeoutMs:2000})).address,expected);
        });
    }
});

test('does not follow redirects and bounds a stalled public IP service',async()=>{
    await withServer((req,res)=>res.writeHead(302,{Location:'https://other.example/'}).end(),async url=>{
        assert.equal((await queryPublicAddress(url,4,{timeoutMs:2000})).status,'unavailable');
    });
    await withServer(()=>{},async url=>{
        const start=Date.now();
        const result=await queryPublicAddress(url,4,{timeoutMs:100});
        assert.equal(result.status,'unavailable');
        assert.match(result.error,/超时/);
        assert.ok(Date.now()-start<2000);
    });
});

test('uses a real IPv6 connection and keeps IPv6 separate from IPv4',async t=>{
    const server=http.createServer((req,res)=>res.end('2606:4700:4700::1111'));
    try {await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'::1',resolve);});}
    catch(error) {if(['EAFNOSUPPORT','EADDRNOTAVAIL'].includes(error.code)){t.skip('IPv6 loopback unavailable');return;}throw error;}
    try {
        const result=await queryPublicAddress(`http://[::1]:${server.address().port}/`,6,{timeoutMs:2000});
        assert.equal(result.address,'2606:4700:4700::1111');
        assert.equal(result.localAddress,'::1');
    } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('reads macOS per-interface DNS and DHCP without assuming PPP is static',()=>{
    const result=parseMacNetworkProfile({SPNetworkDataType:[
        {interface:'en0',_name:'Wi-Fi',IPv4:{ConfigMethod:'DHCP'},DNS:{ServerAddresses:['192.168.1.1']}},
        {interface:'en1',IPv4:{ConfigMethod:'Manual'}},
        {interface:'ppp0',IPv4:{ConfigMethod:'PPP'}}
    ]});
    assert.equal(result.adapters[0].dhcpEnabled,true);
    assert.deepEqual(result.adapters[0].dnsServers,['192.168.1.1']);
    assert.equal(result.adapters[1].dhcpEnabled,false);
    assert.equal(result.adapters[2].dhcpEnabled,null);
});
