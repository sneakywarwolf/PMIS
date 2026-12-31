import { checkScope, instanceHost } from './scope-check';

const outside = (scope: string, instances: string[], extra: object = {}) => checkScope({ scope, ...extra }, [{ affectedInstances: instances }]).outside[0];

describe('scope check', () => {
  it('reads the host of an affected instance, and leaves what has none alone', () => {
    expect(instanceHost('https://user@App.Example.com:8443/login?next=https://evil.test')).toBe('app.example.com');
    expect(instanceHost('GET 10.0.0.5:443/tcp')).toBe('10.0.0.5');
    for (const none of ['/api/users', 'AndroidManifest.xml', 'MainActivity', 'com.acme.wallet', 'C:\\app\\app.exe', 'Login page', 'src/a/b.java']) {
      expect([none, instanceHost(none)]).toEqual([none, null]);
    }
  });

  it('flags another host, not another path or port', () => {
    expect(outside('https://app.example.com/portal', ['https://app.example.com:8443/admin', 'app.example.com', 'https://api.example.com/x', '/health']))
      .toEqual(['https://api.example.com/x']);
  });

  it('a wildcard covers sub-domains, and only those', () => {
    expect(outside('*.example.com', ['a.example.com', 'b.a.example.com', 'example.com', 'badexample.com'])).toEqual(['example.com', 'badexample.com']);
  });

  it('understands address blocks and ranges, also written with spaces', () => {
    expect(outside('10.0.0.0/24, 192.168.1.10 - 20', ['10.0.0.200', '10.0.1.1', '192.168.1.15:22/tcp', '192.168.1.21']))
      .toEqual(['10.0.1.1', '192.168.1.21']);
  });

  it('uses the network scope table', () => {
    const networkScope = [{ ip: '172.16.0.1', domainHostname: 'db.internal.example', purpose: 'Database' }];
    expect(outside('', ['172.16.0.1:5432/tcp', 'db.internal.example', '172.16.0.2'], { subType: 'NETWORK', networkScope })).toEqual(['172.16.0.2']);
  });

  it('says nothing when the scope names no host, and nothing for code review', () => {
    const findings = [{ affectedInstances: ['https://api.acme.test'] }];
    expect(checkScope({ scope: 'com.acme.wallet (Android)' }, findings)).toMatchObject({ checkable: false, unchecked: true, outside: [[]] });
    expect(checkScope({ subType: 'SCR', scope: 'https://git.example.com' }, findings)).toMatchObject({ checkable: false, unchecked: false });
    expect(checkScope({ scope: 'x' }, [{ affectedInstances: ['Login page'] }]).unchecked).toBe(false);
  });
});

test('a long run of punctuation is judged quickly', () => {
  const started = Date.now();
  instanceHost(`${'.'.repeat(2000)}a `.repeat(50) + `${'.'.repeat(500_000)}a`);
  expect(Date.now() - started).toBeLessThan(2000);
});
