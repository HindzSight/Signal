// Dropped into cloudflared's cmd/cloudflared package when building the Android
// binary (see scripts/build-cloudflared-android.sh).
//
// Android has no /etc/resolv.conf, so Go's pure resolver falls back to
// [::1]:53, where nothing listens, and every lookup fails with
// "connection refused". This points the resolver at the DNS servers the app
// passes in SIGNAL_DNS (comma-separated host:port), falling back to public
// resolvers. Each dial picks the next server so Go's built-in retries rotate
// through them.
package main

import (
	"context"
	"net"
	"os"
	"strings"
	"sync/atomic"
)

func init() {
	servers := []string{"1.1.1.1:53", "8.8.8.8:53"}
	if env := os.Getenv("SIGNAL_DNS"); env != "" {
		servers = append(strings.Split(env, ","), servers...)
	}
	var next atomic.Uint32
	net.DefaultResolver = &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			server := servers[int(next.Add(1)-1)%len(servers)]
			var d net.Dialer
			return d.DialContext(ctx, network, server)
		},
	}
}
