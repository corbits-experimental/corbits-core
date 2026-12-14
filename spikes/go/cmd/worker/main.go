// Command worker claims runs of the weather agent from a hub and drives
// them with this spike's executor, its log store, lease and inbox reached
// over the hub's HTTP binding. The model and the tool are scripted. It
// acts as the executor id the hub's first claim answer names, its
// credential's.
//
//	HUB_TOKEN=<executor token> worker -hub http://127.0.0.1:8787
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"intx/event"
	"intx/executor"
	"intx/httpport"
	"intx/internal/fixture"
	"intx/internal/scripted"
	"intx/internal/weatherrun"
	"intx/weather"
)

func main() {
	hub := flag.String("hub", "", "the hub's base URL")
	insecure := flag.Bool("insecure", false, "send the token over plain http to a host that is not loopback")
	model := flag.String("model", "script", "script: answer from the script; hang: never answer")
	ttl := flag.Duration("lease-ttl", 30*time.Second, "how long a lease is held between renewals")
	runs := flag.Int("runs", 0, "exit once this many runs are done (0: never)")
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := work(ctx, *hub, *insecure, os.Getenv("HUB_TOKEN"), *model, *ttl, *runs); err != nil {
		fmt.Fprintln(os.Stderr, "worker:", err)
		os.Exit(1)
	}
}

func work(ctx context.Context, hub string, insecure bool, token, model string, ttl time.Duration, runs int) error {
	codec, err := fixture.Codec()
	if err != nil {
		return err
	}
	client, err := httpport.New(httpport.Options{BaseURL: hub, Token: token, Insecure: insecure, Codec: codec})
	if err != nil {
		return err
	}
	inference := &scripted.Inference{Replies: weatherrun.Replies()}
	if model == "hang" {
		inference = &scripted.Inference{}
	}
	director := weather.Director{Source: weatherrun.Source}
	options := executor.Options{
		Codec: codec, LeaseTTL: ttl,
		Ports: executor.Ports{
			LogStore: client, Lease: client, Inbox: client,
			Driven: map[string]executor.Driven{
				"inference": executor.Blocking(inference.Call), "tools": executor.Blocking(weatherrun.Tools.Call),
			},
		},
		Directors: func(ref, _ string) executor.Director {
			if ref == director.Ref() {
				return director
			}
			return nil
		},
	}
	identity, err := identify(ctx, client)
	if err != nil {
		return err
	}
	options.ExecutorID = identity.ExecutorID
	x := executor.New(options)
	go func() {
		<-ctx.Done()
		x.Stop()
	}()
	claim := httpport.ClaimRequest{
		Max: 4, Format: event.Format,
		Directors: []httpport.DirectorID{{Ref: director.Ref(), Hash: director.Hash()}},
	}
	done := 0
	for ctx.Err() == nil {
		claimed, err := client.Claim(ctx, claim)
		if refused(err) {
			return fmt.Errorf("the hub refused this worker: %w", err)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "worker: claim:", err)
		}
		ids := claimed.RunIDs
		for _, runID := range ids {
			res, err := x.Run(ctx, runID)
			if err != nil {
				fmt.Fprintf(os.Stderr, "worker: run %s: %v\n", runID, err)
				continue
			}
			fmt.Fprintf(os.Stderr, "worker: run %s: %s at head %d\n", runID, res.Status, res.Head)
			if res.Status == executor.Done {
				done++
			}
		}
		if runs > 0 && done >= runs {
			return nil
		}
		if len(ids) == 0 {
			select {
			case <-ctx.Done():
			case <-time.After(200 * time.Millisecond):
			}
		}
	}
	return nil
}

// identify asks the hub who this worker's token is, until it answers or
// refuses.
func identify(ctx context.Context, client *httpport.Client) (httpport.ExecutorIdentity, error) {
	for {
		identity, err := client.Identity(ctx)
		if err == nil {
			return identity, nil
		}
		if refused(err) {
			return identity, fmt.Errorf("the hub refused this worker: %w", err)
		}
		fmt.Fprintln(os.Stderr, "worker: identity:", err)
		select {
		case <-ctx.Done():
			return identity, ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
	}
}

// refused is a 4xx answer to a work call but 408 and 429: no retry fixes it.
func refused(err error) bool {
	var status *httpport.StatusError
	return errors.As(err, &status) && status.Status >= 400 && status.Status < 500 &&
		status.Status != http.StatusRequestTimeout && status.Status != http.StatusTooManyRequests
}
