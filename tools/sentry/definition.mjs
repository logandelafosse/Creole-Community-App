// What our Sentry shows and alerts on: one dashboard, its monitors and one mail alert.
// tools/sentry/sync.mjs makes Sentry match this file (the hosted jobs `sentry-check` and
// `sentry`), so a target changes here, in a pull request, and not by hand in Sentry.
//
// Numbers come from health-watch and robot-check (METRICS in
// supabase/functions/_shared/sentry.ts; a test checks that every name used here is on that
// list), and the stories from members' phones too (apps/mobile/src/stories.ts). `source`
// says whose try it was: robot or member. A number is written the way Sentry writes it: function(value, name, type, unit),
// with "-" for no unit, and sum_if() takes a search first.
//
// Sentry finds things by name. After renaming one here, delete the old one in Sentry.

export const ORGANIZATION = 'logan-delafosse';
export const PROJECT = 'creole-community-app';
/** The hosted project shown. Live takes its place at launch. */
export const ENVIRONMENT = 'dev';

const good = 'sum(value,goal.good,counter,-)';
const total = 'sum(value,goal.total,counter,-)';
const failing = 'max(value,health.failing,gauge,-)';

const stories = (outcome) => `sum_if(\`outcome:${outcome}\`,value,story,counter,-)`;
/** Of the tries that worked or failed, the part that worked. */
const worked = `equation|100 * ${stories('worked')} / (${stories('worked')} + ${stories('failed')})`;
const storyTime = 'p95(value,story.time,distribution,millisecond)';

/** Red below 99, yellow to 99.5, green from there. */
const GREEN_FROM_99_5 = {
  thresholds: { max_values: { max1: 99, max2: 99.5 }, unit: null, preferred_polarity: '+' },
};

/** What the robots try, at the pace set with ops.robots_every(). A refused try, such as a daily limit, isn't counted. */
const QUICK = [
  ['sign_in', 'Signing in works, %', 'Tried by two of our robots. Target: 99.5%.'],
  ['home', 'Home loads, %', 'Tried by one of our robots. Target: 99.5%.'],
  ['block', 'Blocking works, %', 'One robot blocks another. Neither may see the other after.'],
];
/** What members come to do, as a mail says it. The names: STORIES in apps/mobile/src/stories.ts. */
const MEMBERS = [
  ['sign_in', 'signing in'],
  ['join', 'entering a join code'],
  ['home', 'loading Home'],
  ['post', 'posting'],
  ['photo', 'sending a photo'],
  ['comment', 'commenting'],
  ['message', 'sending a message'],
  ['join_group', 'joining a group'],
  ['going', 'saying they are going'],
  ['block', 'blocking someone'],
  ['report', 'reporting'],
  ['delete_account', 'deleting an account'],
];

/** How far down the background goals start. */
const BELOW = 10;

/** The background goals, in the order shown. Targets: ops.slis. */
const GOALS = [
  ['outbox_fresh', 'Notices on time', 'Within 2 minutes. Target: 99%.'],
  ['reminders_on_time', 'Event reminders on time', 'Within 10 minutes. Target: 99%.'],
  ['screening_timely', 'Posts screened on time', 'Within 5 minutes. Target: 99%.'],
];

/** Largest first: a chart keeps only its first ten lines, and Sentry sorts by nothing by itself. */
const most = (number) => ({ aggregates: [number], orderby: `-${number}` });

function widget(title, description, layout, displayType, widgetType, query, more = {}) {
  const { aggregates = [], columns = [], conditions = '', orderby = '' } = query;
  return {
    title,
    description,
    displayType,
    widgetType,
    interval: '1d',
    // The least height Sentry gives each kind when it makes one.
    layout: { ...layout, minH: displayType === 'big_number' ? 1 : 2 },
    queries: [
      {
        name: '',
        fields: [...columns, ...aggregates],
        aggregates,
        columns,
        conditions,
        orderby,
      },
    ],
    ...more,
  };
}

export const dashboard = {
  title: 'Nouzòt: does it work?',
  period: '28d',
  environment: [ENVIRONMENT],
  widgets: [
    ...QUICK.map(([story, title, description], i) =>
      widget(
        title,
        description,
        { x: i * 2, y: 0, w: 2, h: 2 },
        'big_number',
        'tracemetrics',
        {
          aggregates: [worked],
          conditions: `story:${story} source:robot`,
        },
        GREEN_FROM_99_5,
      ),
    ),
    widget(
      'Robots: stories that failed, by day',
      'With the reason. "leak" means a block hid nothing.',
      { x: 0, y: 2, w: 3, h: 2 },
      'bar',
      'tracemetrics',
      {
        ...most(stories('failed')),
        columns: ['story', 'code'],
        conditions: 'outcome:failed source:robot',
      },
      { limit: 10 },
    ),
    widget(
      'Robots: time to load Home, ms',
      '95 of 100 tries were faster. From server to server, so a phone adds its network.',
      { x: 3, y: 2, w: 3, h: 2 },
      'line',
      'tracemetrics',
      { aggregates: [storyTime], conditions: 'story:home source:robot' },
    ),
    widget(
      'Robots: writing works, tries by story',
      'Posting, a photo, a comment, a message, going, a report, joining a group: once a day and after an update. A day with no bar had no try.',
      { x: 0, y: 4, w: 3, h: 2 },
      'bar',
      'tracemetrics',
      {
        ...most(stories('worked')),
        columns: ['story'],
        conditions:
          'story:[post,photo,comment,message,going,report,join_group] outcome:worked source:robot',
      },
      { limit: 7 },
    ),
    widget(
      'Warnings and errors on the server',
      'What our functions wrote to the log, by function and event.',
      { x: 3, y: 4, w: 3, h: 2 },
      'bar',
      'logs',
      { aggregates: ['count(message)'], columns: ['message'] },
      { limit: 10 },
    ),
    widget(
      'Members: what they tried worked, %',
      'All twelve stories, counted by the phone app. A rule that says no, such as a wrong code, and a phone with no connection are left out. Target: 99.5%.',
      { x: 0, y: 6, w: 2, h: 2 },
      'big_number',
      'tracemetrics',
      { aggregates: [worked], conditions: 'source:member' },
      GREEN_FROM_99_5,
    ),
    widget(
      'Members: tries that worked, by story',
      'How much each thing is used, for the ten used most.',
      { x: 2, y: 6, w: 4, h: 2 },
      'bar',
      'tracemetrics',
      {
        ...most(stories('worked')),
        columns: ['story'],
        conditions: 'outcome:worked source:member',
      },
      { limit: 10 },
    ),
    widget(
      'Members: tries that failed, by story',
      'With the reason. Three of one story in a day send a mail.',
      { x: 0, y: 8, w: 3, h: 2 },
      'bar',
      'tracemetrics',
      {
        ...most(stories('failed')),
        columns: ['story', 'code'],
        conditions: 'outcome:failed source:member',
      },
      { limit: 10 },
    ),
    widget(
      'Members: time each story takes, ms',
      '95 of 100 tries were faster, for the ten slowest. Measured on the phone, so its network counts.',
      { x: 3, y: 8, w: 3, h: 2 },
      'line',
      'tracemetrics',
      { ...most(storyTime), columns: ['story'], conditions: 'source:member' },
      { limit: 10 },
    ),
    ...GOALS.map(([goal, title, description], i) =>
      widget(
        `${title}, %`,
        `${description} Under 200 a month, read the counts below instead.`,
        { x: i * 2, y: BELOW, w: 2, h: 2 },
        'big_number',
        'tracemetrics',
        { aggregates: [`equation|100 * ${good} / ${total}`], conditions: `goal:${goal}` },
        // Red below 98, yellow to 99, green from 99.
        {
          thresholds: { max_values: { max1: 98, max2: 99 }, unit: null, preferred_polarity: '+' },
        },
      ),
    ),
    widget(
      'Late or missed, by day',
      'Counted the morning after.',
      { x: 0, y: BELOW + 2, w: 3, h: 2 },
      'bar',
      'tracemetrics',
      { aggregates: [`equation|${total} - ${good}`], columns: ['goal'] },
      { limit: 5 },
    ),
    widget(
      'Handled in all, by day',
      'Notices, reminders and screened posts.',
      { x: 3, y: BELOW + 2, w: 3, h: 2 },
      'bar',
      'tracemetrics',
      { aggregates: [total], columns: ['goal'] },
      { limit: 5 },
    ),
    widget(
      'Health checks failing',
      'The most at one time. Zero is good.',
      { x: 0, y: BELOW + 4, w: 3, h: 2 },
      'line',
      'tracemetrics',
      { aggregates: [failing] },
    ),
    widget(
      'Errors',
      'From the app and the server.',
      { x: 3, y: BELOW + 4, w: 3, h: 2 },
      'bar',
      'error-events',
      { aggregates: ['count()'] },
    ),
    widget(
      'Uses of the app without a crash, %',
      'Phone app only.',
      { x: 0, y: BELOW + 6, w: 2, h: 2 },
      'big_number',
      'metrics',
      { aggregates: ['crash_free_rate(session)'] },
    ),
    widget(
      'Open problems',
      'Newest first.',
      { x: 2, y: BELOW + 6, w: 4, h: 3 },
      'table',
      'issue',
      {
        columns: ['issue', 'title', 'lastSeen', 'firstSeen'],
        conditions: 'is:unresolved',
        orderby: 'date',
      },
      { limit: 10 },
    ),
  ],
};

/** Opens a problem on the day a number goes over `most`, and closes it on the day it's back. */
function dailyMonitor(name, description, aggregate, query, most) {
  return {
    name: `Nouzòt ${ENVIRONMENT}: ${name}`,
    description,
    type: 'metric_issue',
    enabled: true,
    dataSources: [
      {
        queryType: 1,
        dataset: 'events_analytics_platform',
        eventTypes: ['trace_item_metric'],
        query,
        aggregate,
        timeWindow: 86_400,
        environment: ENVIRONMENT,
      },
    ],
    config: { detectionType: 'static' },
    conditionGroup: {
      logicType: 'any',
      conditions: [
        { type: 'gt', comparison: most, conditionResult: 75 },
        { type: 'lte', comparison: most, conditionResult: 0 },
      ],
    },
  };
}

/** Our own monitors. The free plan has 20 for numbers and 1 for an address. */
export function monitors(healthUrl) {
  return [
    dailyMonitor(
      'background work is late',
      'More than 2 notices, reminders or screenings were late or missed in a day.',
      `equation|${total} - ${good}`,
      '',
      2,
    ),
    ...MEMBERS.map(([story, doing]) =>
      dailyMonitor(
        `members have trouble ${doing}`,
        'It failed on their phones 3 times or more in a day. The dashboard has the reasons.',
        'sum(value,story,counter,-)',
        `story:${story} outcome:failed source:member`,
        2,
      ),
    ),
    {
      name: `Nouzòt ${ENVIRONMENT}: the server does not answer`,
      description: 'The public health address failed 3 checks in a row, one an hour.',
      type: 'uptime_domain_failure',
      // With no free place on the plan, Sentry makes it switched off, and the job says so.
      enabled: true,
      dataSources: [{ url: healthUrl, intervalSeconds: 3600, timeoutMs: 20_000, method: 'GET' }],
      config: {
        mode: 1,
        environment: ENVIRONMENT,
        downtimeThreshold: 3,
        recoveryThreshold: 1,
      },
    },
  ];
}

/** One mail when a monitor of ours opens a problem, or one comes back. */
export const mailAlert = {
  name: 'Nouzòt: mail when a monitor fails',
  enabled: true,
  // At most one mail per problem in 5 minutes, so a second failure the same day is heard.
  config: { frequency: 5 },
  triggers: {
    logicType: 'any-short',
    conditions: ['first_seen_event', 'reappeared_event', 'regression_event'].map((type) => ({
      type,
      comparison: true,
      conditionResult: true,
    })),
  },
  actionFilters: [
    {
      logicType: 'all',
      conditions: [],
      actions: [
        {
          type: 'email',
          integrationId: null,
          data: { fallthroughType: 'AllMembers' },
          config: { targetType: 'issue_owners', targetIdentifier: null, targetDisplay: null },
          status: 'active',
        },
      ],
    },
  ],
};
