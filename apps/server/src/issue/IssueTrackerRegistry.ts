import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { IssueTrackerKind, SourceControlProviderKind } from "@t3tools/contracts";
import {
  isLocalIssueTracker,
  isStandaloneIssueTracker,
  type IssueTrackerApi,
  type LocalIssueTrackerApi,
  type StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";

import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as IssueTrackerHostLive from "./IssueTrackerHostLive.ts";

export class IssueTrackerRegistry extends Context.Service<
  IssueTrackerRegistry,
  {
    /** Null for a kind with no implementation, which the service reports as unsupported. */
    readonly get: (kind: IssueTrackerKind) => Effect.Effect<IssueTrackerApi | null>;
    /** The trackers a user connects with a credential of their own, in registration order. */
    readonly standalone: Effect.Effect<ReadonlyArray<StandaloneIssueTrackerApi>>;
    readonly standaloneKinds: ReadonlyArray<IssueTrackerKind>;
    /** The trackers on this machine that say themselves which projects are theirs. */
    readonly local: Effect.Effect<ReadonlyArray<LocalIssueTrackerApi>>;
  }
>()("t3/issue/IssueTrackerRegistry") {}

/** Exported for tests, which stand a registry up from trackers they supply themselves. */
export function fromTrackers(
  trackers: ReadonlyArray<IssueTrackerApi>,
): IssueTrackerRegistry["Service"] {
  const byKind = new Map(trackers.map((tracker) => [tracker.kind, tracker]));
  return {
    get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
    standalone: Effect.succeed(trackers.filter(isStandaloneIssueTracker)),
    standaloneKinds: trackers.filter(isStandaloneIssueTracker).map((tracker) => tracker.kind),
    local: Effect.succeed(trackers.filter(isLocalIssueTracker)),
  };
}

/** Trackers that are not a git host's own. Each signs requests with a credential from Settings. */
const STANDALONE_TRACKERS = new Map([
  [IssueTrackerKind.make("linear"), () => import("@t3tools/issue-tracker-linear/server/driver")],
  [IssueTrackerKind.make("jira"), () => import("@t3tools/issue-tracker-jira/server/driver")],
]);

/** Trackers on this machine, found from a project's folder. Each runs its own command. */
const LOCAL_TRACKERS = new Map([
  [
    IssueTrackerKind.make("quadratique"),
    () => import("@t3tools/issue-tracker-quadratique/server/driver"),
  ],
]);

const make = Effect.gen(function* () {
  const drivers = yield* BuiltInDrivers.SourceControlDrivers;
  const standaloneKinds = [...STANDALONE_TRACKERS.keys()];
  const localKinds = [...LOCAL_TRACKERS.keys()];
  const standaloneTrackers = yield* Cache.makeWith(
    (kind: IssueTrackerKind) =>
      Effect.promise(STANDALONE_TRACKERS.get(kind)!).pipe(Effect.flatMap((module) => module.make)),
    {
      capacity: Number.POSITIVE_INFINITY,
      // A failed import is retried by the next request instead of lasting until restart.
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );
  const localTrackers = yield* Cache.makeWith(
    (kind: IssueTrackerKind) =>
      Effect.promise(LOCAL_TRACKERS.get(kind)!).pipe(Effect.flatMap((module) => module.make)),
    {
      capacity: Number.POSITIVE_INFINITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );
  return IssueTrackerRegistry.of({
    get: Effect.fn("IssueTrackerRegistry.get")(function* (kind) {
      if (STANDALONE_TRACKERS.has(kind)) {
        return yield* Cache.get(standaloneTrackers, kind);
      }
      if (LOCAL_TRACKERS.has(kind)) {
        return yield* Cache.get(localTrackers, kind);
      }
      const instance = yield* drivers.get(SourceControlProviderKind.make(kind));
      return instance?.issues ?? null;
    }),
    standalone: Effect.forEach(standaloneKinds, (kind) => Cache.get(standaloneTrackers, kind)),
    standaloneKinds,
    local: Effect.forEach(localKinds, (kind) => Cache.get(localTrackers, kind)),
  });
});

export const layer = Layer.effect(IssueTrackerRegistry, make).pipe(
  Layer.provide(Layer.merge(BuiltInDrivers.layer, IssueTrackerHostLive.layer)),
);
