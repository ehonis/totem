// Strava: rides, runs, mileage and gear, read through Bushido's grant (docs/strava.md).
import { ANN, S_BOOL, S_LIST, S_NUM, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

export const strava: ToolFamily = {
  id: 'strava',
  gateway: 'bridge',
  about: 'Strava, via the Totem bridge',
  gatewayInstructions: 'strava__* tools are Totem\'s own Strava connector (rides, runs, mileage, gear odometers); every '
    + 'quantity carries both unit systems and dates are the athlete\'s local date.',
  instructions: [
    'FITNESS. His training data is here too. WHOOP feeds the sleep habit (totem_get_habits: sleep',
    'performance, stages, recovery). Strava is the totem_strava_* tools: activities with distance, speed',
    'or pace, elevation, heart rate and power; each bike\'s odometer; Strava\'s own four-week, year-to-date',
    'and all-time totals; mileage rolled up by week, month, year, sport or bike from a local cache; routes,',
    'segments and clubs. Every Strava quantity comes in both unit systems — quote miles, mph and feet',
    'unless he asks otherwise — and is dated by his local calendar. "How many miles are on my bike" is',
    'totem_strava_get_gear, not a sum over rides. totem_strava_update_activity and',
    'totem_strava_create_activity write to his real Strava account, so read first and say what you did.',
  ].join('\n'),
  tools: [
    {
      name: 'totem_strava_get_status',
      title: 'Strava connection status',
      description:
        'Is Strava connected, as whom, with which scopes, and how much API budget is left. Also reports the '
        + 'local activity cache (how many activities, how old, whether history is complete). Call this first '
        + 'if any other totem_strava_* tool fails.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: out({
        configured: S_BOOL, connected: S_BOOL, needsReauth: S_BOOL,
        state: { ...S_STR, enum: ['unconfigured', 'disconnected', 'needs-reauth', 'missing-scopes', 'ready'] },
        detail: S_STR,
        athlete: { type: ['object', 'null'], description: 'Who is connected: id, name, username, profile url.' },
        scopes: { type: 'array', items: S_STR }, missingScopes: { type: 'array', items: S_STR },
        rateLimit: { type: ['object', 'null'], description: 'Last-seen X-RateLimit usage: overall and read buckets, 15-minute and daily.' },
        cache: { ...S_OBJ, description: 'Local activity mirror: count, updatedAt, oldestStart, newestStart, complete, ageMinutes.' },
      }, { required: ['fetchedAt', 'state'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_strava_get_athlete',
      title: 'Read Strava profile and totals',
      description:
        'The owner\'s Strava profile — name, weight, FTP, bikes and shoes (each with its odometer in miles and km) — '
        + 'plus Strava\'s own totals: trailing four weeks, year-to-date and all-time, per ride/run/swim. Set '
        + 'includeZones for his heart-rate and power zone boundaries.',
      inputSchema: {
        type: 'object',
        properties: {
          includeStats: { type: 'boolean', description: 'Include recent/YTD/all-time totals. Default true.' },
          includeZones: { type: 'boolean', description: 'Include HR and power zone boundaries. Default false.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        athlete: { ...S_OBJ, description: 'Profile: name, weightKg/weightLb, ftp, bikes[], shoes[] (each with distanceMi/distanceKm odometer), clubs[].' },
        stats: { type: ['object', 'null'], description: 'ride/run/swim × recent (4 weeks)/ytd/all, each with count, distanceMi/Km, movingHours, elevationFt.' },
        zones: { type: ['object', 'null'], description: 'heartRate.zones[] and power.zones[] boundaries, when requested.' },
      }, { required: ['fetchedAt', 'athlete'] }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true },
    },
    {
      name: 'totem_strava_get_activities',
      title: 'Read Strava activities',
      description:
        'List the owner\'s Strava activities — rides, runs, walks, hikes, lifts, climbs — newest first, each with '
        + 'distance (mi and km), moving and elapsed time, elevation, average/max speed or pace, heart rate, '
        + 'power, cadence, relative effort, gear id, and the local date it happened. Filter by a window '
        + '(days back, or after/before dates) and by sport — a family like "ride" or "run", or an exact '
        + 'Strava sport_type like "GravelRide". Live by default; source "cache" reads the local mirror instead.',
      inputSchema: {
        type: 'object',
        properties: {
          days: { type: 'number', description: 'Look-back window in days from now. Default 30. Ignored when after/before are given.' },
          after: { type: 'string', description: 'Only activities starting after this ISO date (YYYY-MM-DD).' },
          before: { type: 'string', description: 'Only activities starting before this ISO date.' },
          sport: { type: 'string', description: 'Family (ride, run, walk, hike, swim, lift, climbing, mobility) or exact sport_type. Comma-separate for several. Omit for everything.' },
          limit: { type: 'number', description: 'Maximum activities returned. Default 200.' },
          source: { type: 'string', enum: ['live', 'cache'], description: 'live (default) asks Strava; cache reads the local activity mirror, which is faster and does not spend API budget.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        activities: S_LIST('Newest first: id, name, sport, family, date (local), startLocal, distanceMi/Km, movingMin, elapsedMin, elevationFt, avgMph/paceLabel, avgHr, maxHr, avgWatts, kilojoules, sufferScore, gearId, url.'),
        count: S_NUM,
        window: { ...S_OBJ, description: 'The window actually queried.' },
        sport: { type: ['string', 'null'] },
        cache: { ...S_OBJ, description: 'source=cache only: the mirror\'s count/updatedAt/complete.' },
      }, { required: ['fetchedAt', 'activities', 'count'] }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_strava_get_activity',
      title: 'Read one Strava activity',
      description:
        'One activity in full: everything the list gives plus description, calories, gear name, splits, best '
        + 'efforts and segment efforts. Optionally add laps, time-in-zone (heart rate and power), raw streams '
        + '(per-second heartrate/watts/altitude/velocity_smooth/cadence/temp/latlng/distance/time/grade_smooth), '
        + 'comments and kudos. Streams are large — ask only for the keys you need.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Activity id from totem_strava_get_activities. Required.' },
          laps: { type: 'boolean', description: 'Include laps. Default false.' },
          zones: { type: 'boolean', description: 'Include time in each HR/power zone. Default false.' },
          efforts: { type: 'boolean', description: 'Include every segment effort (can be long). Default false.' },
          streams: { type: 'array', items: { type: 'string' }, description: 'Stream keys to include, e.g. ["heartrate","watts","altitude"].' },
          comments: { type: 'boolean', description: 'Include comments. Default false.' },
          kudos: { type: 'boolean', description: 'Include who gave kudos. Default false.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({
        activity: { ...S_OBJ, description: 'Detail: every list field plus description, calories, gear, splitsMetric/Standard, laps, bestEfforts, segmentEfforts, and zones/streams/comments/kudos when requested.' },
      }, { required: ['fetchedAt', 'activity'] }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_strava_get_gear',
      title: 'Read bikes and shoes',
      description:
        'The owner\'s bikes and shoes with brand, model, weight and the odometer Strava keeps for each (miles and km). '
        + '"How many miles are on my bike" is answered here, not by summing rides. Pass an id (b… for a bike, '
        + 'g… for shoes) for one item, or nothing for all of them.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Gear id, e.g. "b1234567". Omit for every bike and pair of shoes.' } },
        additionalProperties: false,
      },
      outputSchema: out({
        gear: { ...S_OBJ, description: 'With id: one item — name, brand, model, weightLb, distanceMi/Km odometer, retired, primary.' },
        bikes: S_LIST('Without id: every bike, same shape.'),
        shoes: S_LIST('Without id: every pair of shoes.'),
        athleteId: { type: ['number', 'string', 'null'] },
      }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_strava_get_mileage',
      title: 'Roll up mileage',
      description:
        'Distance, time and elevation rolled up by week, month, year, day, sport, family, gear or all, from the '
        + 'local activity cache — the right tool for "how far did I ride in August", "miles per week this '
        + 'summer", or "how much of my riding is on the gravel bike". Refreshes the cache first when it is stale. '
        + 'Each bucket carries count, distanceMi/Km, movingMin, elevationFt and a distance-weighted avgMph.',
      inputSchema: {
        type: 'object',
        properties: {
          group: { type: 'string', enum: ['day', 'week', 'month', 'year', 'sport', 'family', 'gear', 'all'], description: 'Bucket. Default week (Monday-start, labelled by the Monday).' },
          days: { type: 'number', description: 'Only activities in the last N days. Omit for the whole cache.' },
          from: { type: 'string', description: 'Only activities on or after this local date (YYYY-MM-DD). Overrides days.' },
          to: { type: 'string', description: 'Only activities on or before this local date.' },
          sport: { type: 'string', description: 'Family or exact sport_type filter, e.g. "ride". Omit for everything.' },
          gearId: { type: 'string', description: 'Only activities on this bike/shoes.' },
          refresh: { type: 'boolean', description: 'Refresh the cache first even if fresh. Default: only when older than 30 minutes.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        group: S_STR,
        filter: S_OBJ,
        matched: { ...S_NUM, description: 'Activities that passed the filter.' },
        total: { ...S_OBJ, description: 'count, distanceMi/Km, movingMin, elevationFt over every bucket.' },
        buckets: S_LIST('key (e.g. 2026-09-06 for a week, 2026-09 for a month, a gear id, a sport), count, distanceMi/Km, movingMin, movingHours, elevationFt, avgMph, sports{}, first, last.'),
        cache: { ...S_OBJ, description: 'count, updatedAt, ageMinutes, complete, and a note if the refresh failed.' },
      }, { required: ['fetchedAt', 'group', 'buckets', 'total'] }),
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
    },
    {
      name: 'totem_strava_get_routes',
      title: 'Read routes',
      description: 'The owner\'s saved Strava routes (distance, elevation, estimated time, segments). Pass an id for one route; add streams for its latlng/altitude/distance series.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Route id. Omit to list.' },
          streams: { type: 'boolean', description: 'With id: include the route\'s streams. Default false.' },
          limit: { type: 'number', description: 'When listing: how many. Default 50.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        routes: S_LIST('Without id: name, type, distanceMi, elevationFt, estimatedMovingMin, starred, url.'),
        count: S_NUM,
        route: { ...S_OBJ, description: 'With id: the route, its segments, and streams when requested.' },
      }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true },
    },
    {
      name: 'totem_strava_get_segments',
      title: 'Read segments',
      description:
        'Strava segments. mode "starred" lists his starred segments; "detail" is one segment with his PR; '
        + '"efforts" is his attempts on a segment; "effort" is one segment effort; "explore" finds popular '
        + 'segments inside a lat/lng box.',
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['starred', 'detail', 'efforts', 'effort', 'explore'], description: 'Default starred.' },
          id: { type: 'string', description: 'Segment id (detail, efforts) or segment effort id (effort).' },
          bounds: { type: 'string', description: 'explore: "swLat,swLng,neLat,neLng".' },
          activityType: { type: 'string', enum: ['running', 'riding'], description: 'explore: filter by sport.' },
          page: { type: 'number', description: 'Page for list modes. Default 1.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        mode: S_STR,
        segments: S_LIST('starred/explore: name, distanceMi, avgGrade, climbCategory, city, prTime, url.'),
        segment: { ...S_OBJ, description: 'detail: one segment with his PR and effort count.' },
        efforts: S_LIST('efforts: his attempts — elapsedSec, startLocal, avgHr, avgWatts, prRank.'),
        effort: S_OBJ,
        count: S_NUM,
      }, { required: ['fetchedAt', 'mode'] }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true },
    },
    {
      name: 'totem_strava_get_clubs',
      title: 'Read clubs',
      description: 'Strava clubs the owner belongs to. Pass an id for one club\'s detail.',
      inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Club id. Omit to list his clubs.' } }, additionalProperties: false },
      outputSchema: out({ clubs: S_LIST('name, sportType, city, memberCount, url.'), count: S_NUM, club: S_OBJ }),
      annotations: ANN.readRemote,
      voice: { chat: true, speaker: true },
    },
    {
      name: 'totem_strava_update_activity',
      title: 'Edit a Strava activity',
      description:
        'Edit one of the owner\'s Strava activities: rename it, set the description, change the sport type, tag the '
        + 'bike or shoes (gearId, or null to clear), mark it a commute or trainer ride, or hide it from feeds. '
        + 'This writes to his real Strava account immediately. Read the activity first so you edit the right one.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Activity id. Required.' },
          name: { type: 'string' },
          description: { type: 'string' },
          sportType: { type: 'string', description: 'A Strava sport_type such as Ride, GravelRide, MountainBikeRide, Run, TrailRun, Walk, Hike, WeightTraining, RockClimbing.' },
          gearId: { type: ['string', 'null'], description: 'Gear id from totem_strava_get_gear, or null to clear.' },
          commute: { type: 'boolean' },
          trainer: { type: 'boolean' },
          hideFromHome: { type: 'boolean' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      outputSchema: out({
        ok: S_BOOL,
        updated: { type: 'array', items: S_STR, description: 'The fields that were sent.' },
        activity: { ...S_OBJ, description: 'The activity after the edit.' },
      }, { required: ['fetchedAt', 'ok'] }),
      annotations: ANN.editRemote,
      audit: 'strava.activity.update',
      voice: { live: true },
    },
    {
      name: 'totem_strava_create_activity',
      title: 'Log a manual Strava activity',
      description:
        'Log a manual activity on Strava — one that no device recorded. Needs a name, a sport type, the local '
        + 'start time and the elapsed seconds; distance in metres and a description are optional. Creates a real '
        + 'activity in his account. Do not use this for something a device already uploaded.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          sportType: { type: 'string', description: 'Strava sport_type, e.g. Ride, Run, Walk, Hike, WeightTraining, RockClimbing, Workout.' },
          startDateLocal: { type: 'string', description: 'Local start, ISO 8601, e.g. "2026-09-07T18:30:00".' },
          elapsedSec: { type: 'number', description: 'Duration in seconds.' },
          description: { type: 'string' },
          distanceMeter: { type: 'number', description: 'Distance in metres (1 mile = 1609.344 m).' },
          trainer: { type: 'boolean' },
          commute: { type: 'boolean' },
        },
        required: ['name', 'sportType', 'startDateLocal', 'elapsedSec'],
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, activity: { ...S_OBJ, description: 'The created activity, with its id and url.' } }, { required: ['fetchedAt', 'ok'] }),
      annotations: ANN.addRemote,
      audit: 'strava.activity.create',
      voice: { live: true },
    },
    {
      name: 'totem_strava_update_athlete',
      title: 'Set Strava weight',
      description: 'Set the owner\'s weight on his Strava profile (used for power-to-weight and calorie estimates). Pass weightKg or weightLb.',
      inputSchema: {
        type: 'object',
        properties: {
          weightKg: { type: 'number' },
          weightLb: { type: 'number' },
        },
        additionalProperties: false,
      },
      outputSchema: out({ ok: S_BOOL, athlete: { ...S_OBJ, description: 'The profile after the change.' } }, { required: ['fetchedAt', 'ok'] }),
      annotations: ANN.editRemote,
      audit: 'strava.athlete.update',
    },
    {
      name: 'totem_strava_sync',
      title: 'Refresh the Strava cache',
      description:
        'Refresh the local Strava activity cache that totem_strava_get_mileage reads. Incremental by default '
        + '(new and recently edited activities); full walks his entire history backwards, a few hundred activities '
        + 'per call, and is resumable — run it again until complete is true. Costs one API read per 200 activities.',
      inputSchema: {
        type: 'object',
        properties: {
          full: { type: 'boolean', description: 'Walk back through all history rather than fetching only what is new. Default false.' },
          pages: { type: 'number', description: 'Maximum pages (200 activities each) to fetch this call. Default 5, or 25 for full.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        mode: { ...S_STR, enum: ['full', 'incremental'] },
        added: S_NUM, updated: S_NUM, pages: S_NUM, count: S_NUM,
        complete: { ...S_BOOL, description: 'False means older history remains — call again with full:true to continue.' },
        updatedAt: S_STR, oldestStart: { type: ['string', 'null'] }, newestStart: { type: ['string', 'null'] },
      }, { required: ['fetchedAt', 'mode', 'count'] }),
      // Writes a local file, so not read-only; never destroys (upserts by id);
      // running it twice changes nothing more; and it reaches Strava to do it.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      audit: 'strava.sync',
      voice: { chat: true, live: true },
    },
  ],
}
