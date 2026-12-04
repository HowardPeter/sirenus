# CloudWatch alarms on POST /checkout only. GET /catalog is the control route and has none.
# Needs detailed_metrics_enabled on the stage (api.tf) for the Method/Resource dimensions.
#
# Paging: only the two composites are pages (the core's EventBridge rule matches the "sirenus-page-" prefix):
#   sirenus-page-demo-checkout-errors   = burn short AND burn long  (drill "The Regex")
#   sirenus-page-demo-checkout-latency  = latency p99               (drill "The Slow Morning")
# Their children (burn short, burn long, latency p99) have no actions of their own.
# The 5xx-rate alarm is display-only: not in the composite, no actions.

locals {
  checkout_dims = {
    ApiId    = aws_apigatewayv2_api.shop.id
    Stage    = aws_apigatewayv2_stage.default.name
    Method   = "POST"
    Resource = "/checkout"
  }

  alarm_actions = var.alarm_sns_topic_arn == null ? [] : [var.alarm_sns_topic_arn]

  # Error budget in percent (SLO 99% -> 1). burn = 5xx% / budget%, so 100% errors at SLO 99% is burn 100.
  checkout_error_budget_pct = 100 - var.checkout_slo_pct

  # Short window: "still burning now" (fast reset). Long window: "has burned for a while" (no blips).
  checkout_burn_windows = {
    short = var.checkout_burn_short_window_seconds
    long  = var.checkout_burn_long_window_seconds
  }

  # Two pages, one per failure mode, so each drill opens an incident with its own summary and alarm
  # name (owner decision 2026-11-29, docs/briefs/m8-drill-fix-2.md). Keys are the scenario `pageAlarm`
  # values in demo-harness/scenarios. Descriptions are read aloud by Polly on the page call: plain
  # words, no < or >, at most 140 characters (checked below).
  page_alarm_names = {
    errors  = "${var.project_name}-page-${local.env}-checkout-errors"
    latency = "${var.project_name}-page-${local.env}-checkout-latency"
  }
  page_alarms = {
    errors = {
      name        = local.page_alarm_names.errors
      description = "Checkout on the demo shop is failing. Errors are burning the error budget over ${var.checkout_burn_rate_threshold} times faster than allowed."
      rule        = "ALARM(\"${aws_cloudwatch_metric_alarm.checkout_burn["short"].alarm_name}\") AND ALARM(\"${aws_cloudwatch_metric_alarm.checkout_burn["long"].alarm_name}\")"
    }
    latency = {
      name        = local.page_alarm_names.latency
      description = "Checkout on the demo shop is slow. The slowest checkouts take over ${var.checkout_latency_p99_threshold_ms} milliseconds."
      rule        = "ALARM(\"${aws_cloudwatch_metric_alarm.checkout_latency_p99.alarm_name}\")"
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "checkout_5xx_rate" {
  alarm_name        = "${local.name_prefix}-checkout-5xx-rate"
  alarm_description = "Display only, not paged. POST /checkout 5xx rate >= ${var.checkout_5xx_rate_threshold_pct}% (only when >= ${var.checkout_5xx_min_requests} requests in the period). Baseline 0%."

  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.checkout_5xx_rate_threshold_pct
  evaluation_periods  = var.alarm_evaluation_periods
  datapoints_to_alarm = var.alarm_datapoints_to_alarm
  treat_missing_data  = "notBreaching"

  metric_query {
    id = "m5xx"
    metric {
      namespace   = "AWS/ApiGateway"
      metric_name = "5xx"
      dimensions  = local.checkout_dims
      period      = var.alarm_period_seconds
      stat        = "Sum"
    }
  }

  metric_query {
    id = "mcount"
    metric {
      namespace   = "AWS/ApiGateway"
      metric_name = "Count"
      dimensions  = local.checkout_dims
      period      = var.alarm_period_seconds
      stat        = "Sum"
    }
  }

  metric_query {
    id          = "rate"
    label       = "POST /checkout 5xx rate (%)"
    expression  = "IF(mcount >= ${var.checkout_5xx_min_requests}, 100 * FILL(m5xx, 0) / mcount, 0)"
    return_data = true
  }

  tags = { Name = "${local.name_prefix}-checkout-5xx-rate" }
}

# --- Multi-window burn rate ------------------------------------------------------
#
# How CloudWatch evaluates these (AWS docs, "Alarm evaluation" and "PutMetricAlarm"):
#   - Any alarm with a period of 60 s or more is evaluated every minute, on a sliding window that advances
#     1 minute per evaluation and is not aligned to the clock. "Period 5 min, 1 evaluation period: at the end
#     of minute 6 the alarm uses data from minutes 2 to 6."
#   - So period = W with evaluation_periods = 1 is a rolling W-minute window, re-checked every minute.
#     That is how each window below is built; no M of N.
#   - Metric math alarms take their period from each MetricStat; both metrics here use the same period W.
#     Period x evaluation periods must stay <= 1 day (periods under 1 h), and periods must be multiples of 60.
#   - API Gateway data comes in 1-minute buckets, so "minutes of bad data" moves in whole minutes.
#   - The alarm is judged about 5 s after each minute, when the newest bucket is still only partly
#     published. Each minute is judged once; a late bucket is never re-judged for that slot.
#
# Why Ws >= 2 min (incident 2026-11-29, drill runs 18:54 and 19:09, docs/briefs/m8-drill-fix-4.md):
#   With Ws = 1 min the short window held only that partial bucket. When fewer than
#   checkout_5xx_min_requests of its requests had landed, IF(mcount >= min) gave 0, so the short alarm
#   stayed OK through minutes of 100% errors (seen: 20/20 bad, burn read as 0; 13/25 bad, read as 20).
#   The 18:54 run paged only 1 min after its fault ended; the 19:09 run never paged. With Ws = 2 min the
#   window always holds one complete bucket (20 requests, all bad), which clears both guards on its own.
#
# Math, defaults SLO 99% (budget 1%), burn threshold B = 14.4, short Ws = 2 min, long Wl = 6 min.
#   burn(W) = (5xx / Count over W) / budget. Fault flag rate=1 makes every checkout a 500, so with steady
#   traffic and t minutes of fault inside W: burn = (t / W) / 0.01 = 100 t / W. Breach when burn >= B,
#   i.e. t >= B W / 100.
#   Fire (composite needs short AND long):
#     short: t >= 14.4 * 2 / 100 = 0.29 min
#     long:  t >= 14.4 * 6 / 100 = 0.86 min   <- governs; < 1 min, so one full bad bucket is enough
#     Worst case the fault starts at the end of a bucket, so the first full bad bucket closes <= 2 min after
#     the switch. Plus L = API Gateway metric publish delay (typically ~1 min; not a documented SLA)
#     -> ALARM about 2-3 min after the switch.
#     Wl must stay <= 100 / B (6.9 min at B 14.4): above that, one full bad minute is not enough and the
#     fire time grows by a minute.
#   Recover (composite is OK as soon as either child is OK; short resets first):
#     short is OK when bad data in the last Ws minutes < B Ws / 100 = 0.29 min, i.e. once the last bad
#     bucket (the one where the fault was switched off) has left the 2-minute window: <= 3 min after the
#     switch, plus L -> OK about 3-4 min after the fault is off. (Ws = 1 min closed a minute sooner but
#     missed pages, see above; back to 2 min by owner decision 2026-11-29.)
#     The long window stays breaching for up to Wl (1 - B/100) = 5.1 min, but the AND no longer holds.
#   This is the SRE "1 h / 5 min at 14.4x" page, squeezed to minutes for a live demo. The long window still
#   does its job (needs most of a minute of sustained 100% errors, or ~15% errors for 6 minutes).
#   Traffic volume cancels out of the ratio; it only has to clear the min-request guard
#   (loadgen 20/min -> 40 requests in the short window, 120 in the long one; at judging time the
#   complete bucket alone brings 20 >= the default guard of 10).

resource "aws_cloudwatch_metric_alarm" "checkout_burn" {
  for_each = local.checkout_burn_windows

  alarm_name        = "${local.name_prefix}-checkout-burn-${each.key}"
  alarm_description = "POST /checkout error-budget burn rate over the last ${each.value / 60} min >= ${var.checkout_burn_rate_threshold}x (SLO ${var.checkout_slo_pct}%, only when >= ${var.checkout_5xx_min_requests} requests). Part of ${local.page_alarm_names.errors}."

  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.checkout_burn_rate_threshold
  evaluation_periods  = 1 # Period = whole window; evaluated every minute on a sliding window.
  datapoints_to_alarm = 1
  treat_missing_data  = "notBreaching" # No traffic = no burn.

  metric_query {
    id = "m5xx"
    metric {
      namespace   = "AWS/ApiGateway"
      metric_name = "5xx"
      dimensions  = local.checkout_dims
      period      = each.value
      stat        = "Sum"
    }
  }

  metric_query {
    id = "mcount"
    metric {
      namespace   = "AWS/ApiGateway"
      metric_name = "Count"
      dimensions  = local.checkout_dims
      period      = each.value
      stat        = "Sum"
    }
  }

  metric_query {
    id          = "burn"
    label       = "POST /checkout burn rate, ${each.value / 60} min window (x budget)"
    expression  = "IF(mcount >= ${var.checkout_5xx_min_requests}, 100 * FILL(m5xx, 0) / mcount / ${local.checkout_error_budget_pct}, 0)"
    return_data = true
  }

  tags = { Name = "${local.name_prefix}-checkout-burn-${each.key}" }
}

# --- Latency p99 ---------------------------------------------------------------------
# M1 baseline (warm): p50 26 ms, p99 145 ms. The fault switch adds up to 3000 ms (local.fault_latency_ms_max).
# 2 of 3 one-minute datapoints, so a single cold-start minute does not page.

resource "aws_cloudwatch_metric_alarm" "checkout_latency_p99" {
  alarm_name        = "${local.name_prefix}-checkout-latency-p99"
  alarm_description = "POST /checkout p99 latency >= ${var.checkout_latency_p99_threshold_ms} ms. M1 warm baseline p99 145 ms; the threshold is ~7x that, so jitter never trips it and a latency fault of 1000-3000 ms does. Part of ${local.page_alarm_names.latency}."

  namespace          = "AWS/ApiGateway"
  metric_name        = "Latency"
  dimensions         = local.checkout_dims
  period             = var.alarm_period_seconds
  extended_statistic = "p99"

  # ~20 checkouts/min is a small sample for p99 (it is close to the max). Evaluate anyway: that is what the
  # latency fault drill needs, and 2 of 3 absorbs a lone slow request.
  evaluate_low_sample_count_percentiles = "evaluate"

  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.checkout_latency_p99_threshold_ms
  evaluation_periods  = var.alarm_evaluation_periods
  datapoints_to_alarm = var.alarm_datapoints_to_alarm
  treat_missing_data  = "notBreaching"

  tags = { Name = "${local.name_prefix}-checkout-latency-p99" }
}

# --- Pages (composite) ----------------------------------------------------------------
# One composite per failure mode. A composite (not the metric alarm itself) pages, so the children keep
# no actions and the sirenus:logs tag sits on what the core reads.

locals {
  # Metric alarms in each composite's rule. The drill re-arms them when its fault goes on (see
  # demo-harness/src/drill/alarms.ts rearmPageAlarm): a composite only re-evaluates when a child changes.
  page_alarm_children = {
    errors  = [for w in keys(local.checkout_burn_windows) : aws_cloudwatch_metric_alarm.checkout_burn[w]]
    latency = [aws_cloudwatch_metric_alarm.checkout_latency_p99]
  }

  # { errors = { name, arn, children }, latency = { ... } }: drill env PAGE_ALARMS and outputs/demo.json.
  page_alarm_outputs = {
    for k, a in aws_cloudwatch_composite_alarm.checkout_page : k => {
      name     = a.alarm_name
      arn      = a.arn
      children = [for c in local.page_alarm_children[k] : { name = c.alarm_name, arn = c.arn }]
    }
  }
}

resource "aws_cloudwatch_composite_alarm" "checkout_page" {
  for_each = local.page_alarms

  alarm_name        = each.value.name
  alarm_description = each.value.description
  alarm_rule        = each.value.rule

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions

  # sirenus:logs (M7): the core's web-context searches log groups with this prefix (checkout, catalog
  # and loadgen Lambdas). It is how a client declares its logs; the core does not know this stack.
  tags = {
    Name           = each.value.name
    "sirenus:logs" = "/aws/lambda/${local.name_prefix}-"
  }

  lifecycle {
    precondition {
      condition     = length(each.value.description) <= 140 && !strcontains(each.value.description, "<") && !strcontains(each.value.description, ">")
      error_message = "A page alarm description is read aloud on the call: keep it <= 140 characters with no < or >."
    }
  }
}
