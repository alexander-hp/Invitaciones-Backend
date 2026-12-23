function FindProxyForURL(url, host) {
  host = host.toLowerCase();
  if (host === 'd3rcpqu85e5dwp.cloudfront.net' || host === 'd3qkhrbm36g9qm.cloudfront.net' || host === 'velisse.kyndrasoft.com') {
    return 'PROXY 10.203.194.1:3128';
  }
  return 'DIRECT';
}
