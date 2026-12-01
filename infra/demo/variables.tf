variable "project_name" {
  description = "Project name, used as the prefix for resource names."
  type        = string
  default     = "sirenus"
}

variable "region" {
  description = "AWS region for this stack's resources."
  type        = string
  default     = "us-east-1"
}

variable "tags" {
  description = "Extra tags for this stack's resources, on top of the project and env tags."
  type        = map(string)
  default     = {}
}

variable "database_url" {
  description = "Supabase transaction-pooler connection string (port 6543). Set in terraform.tfvars; never commit it."
  type        = string
  sensitive   = true
}

variable "supabase_db_host" {
  description = "Supabase direct DB host (db.<project>.supabase.co). Only used in the checkout db-timeout fault log line."
  type        = string
}

variable "checkout_reserved_concurrency" {
  description = "Reserved concurrency for the checkout Lambda. -1 = no reservation (the account limit is too low to reserve; use 5 once it is raised)."
  type        = number
  default     = -1
}

variable "catalog_reserved_concurrency" {
  description = "Reserved concurrency for the catalog Lambda. -1 = no reservation (the account limit is too low to reserve; use 2 once it is raised)."
  type        = number
  default     = -1
}

variable "lambda_memory_mb" {
  description = "Memory for both Lambdas. More memory also means more CPU, which shortens the Prisma bundle's cold start."
  type        = number
  default     = 512
}

variable "log_retention_days" {
  description = "Retention for the Lambda and API Gateway log groups."
  type        = number
  default     = 14
}

variable "workload_boundary_arn" {
  description = "Permissions boundary ARN for the Lambda roles. Leave null for manual applies; set it to the bootstrap stack's workload_boundary_arn output only if the CI deploy role applies this stack."
  type        = string
  default     = null
}

# --- Alarms (POST /checkout only) ----------------------------------------------

variable "checkout_5xx_rate_threshold_pct" {
  description = "POST /checkout 5xx rate (percent of requests) at or above which the alarm fires. Baseline is 0%."
  type        = number
  default     = 5

  validation {
    condition     = var.checkout_5xx_rate_threshold_pct > 0 && var.checkout_5xx_rate_threshold_pct <= 100
    error_message = "checkout_5xx_rate_threshold_pct must be in (0, 100]."
  }
}

variable "checkout_5xx_min_requests" {
  description = "Minimum POST /checkout requests in a 5xx-rate period or a burn-rate window before the ratio counts; below this it is treated as 0."
  type        = number
  default     = 10

  validation {
    condition     = var.checkout_5xx_min_requests >= 1
    error_message = "checkout_5xx_min_requests must be at least 1."
  }
}

variable "checkout_latency_p99_threshold_ms" {
  description = "POST /checkout p99 latency (ms) at or above which the alarm fires. M1 warm baseline p99 145 ms; 1000 ms is ~7x that, so warm jitter never trips it and a latency fault of 1000-3000 ms does. Keep it under fault_latency_ms_max (3000) or the latency fault cannot page."
  type        = number
  default     = 1000

  validation {
    condition     = var.checkout_latency_p99_threshold_ms > 0 && var.checkout_latency_p99_threshold_ms < 3000
    error_message = "checkout_latency_p99_threshold_ms must be in (0, 3000): the fault switch adds at most 3000 ms."
  }
}

variable "checkout_slo_pct" {
  description = "POST /checkout availability SLO in percent (non-5xx / all requests). The error budget is 100 minus this."
  type        = number
  default     = 99

  validation {
    condition     = var.checkout_slo_pct > 0 && var.checkout_slo_pct < 100
    error_message = "checkout_slo_pct must be in (0, 100)."
  }
}

variable "checkout_burn_rate_threshold" {
  description = "Burn-rate multiple (x error budget) at or above which each burn window breaches. 14.4 is the SRE fast-burn page. Must be reachable: below 100 / (100 - SLO)."
  type        = number
  default     = 14.4

  validation {
    condition     = var.checkout_burn_rate_threshold > 0 && var.checkout_burn_rate_threshold * (100 - var.checkout_slo_pct) < 100
    error_message = "checkout_burn_rate_threshold must be positive and below 100 / (100 - checkout_slo_pct), or even 100% errors never breach."
  }
}

variable "checkout_burn_short_window_seconds" {
  description = "Short burn-rate window in seconds (the alarm period, evaluated every minute on a sliding window). Sets how fast the page clears. At least 120: a 60 s window is judged on a half-published minute and can miss a page. See the math in alarms.tf."
  type        = number
  default     = 120

  validation {
    condition     = var.checkout_burn_short_window_seconds >= 120 && var.checkout_burn_short_window_seconds % 60 == 0
    error_message = "checkout_burn_short_window_seconds must be a multiple of 60 and at least 120 (a 60 s window misses pages, see alarms.tf)."
  }
}

variable "checkout_burn_long_window_seconds" {
  description = "Long burn-rate window in seconds. Sets how fast the page fires: keep it <= 6000 / burn threshold seconds (100 / B minutes) so one full bad minute is enough. See the math in alarms.tf."
  type        = number
  default     = 360

  validation {
    condition = (
      var.checkout_burn_long_window_seconds % 60 == 0 &&
      var.checkout_burn_long_window_seconds > var.checkout_burn_short_window_seconds &&
      var.checkout_burn_long_window_seconds <= 86400
    )
    error_message = "checkout_burn_long_window_seconds must be a multiple of 60, longer than the short window, and at most 86400."
  }
}

variable "alarm_period_seconds" {
  description = "Alarm evaluation period in seconds."
  type        = number
  default     = 60

  validation {
    condition     = var.alarm_period_seconds >= 60 && var.alarm_period_seconds % 60 == 0
    error_message = "alarm_period_seconds must be a multiple of 60."
  }
}

variable "alarm_evaluation_periods" {
  description = "Number of recent periods each alarm looks at (the N in M of N)."
  type        = number
  default     = 3
}

variable "alarm_datapoints_to_alarm" {
  description = "Breaching datapoints within the evaluation periods needed to alarm (the M in M of N)."
  type        = number
  default     = 2

  validation {
    condition     = var.alarm_datapoints_to_alarm >= 1 && var.alarm_datapoints_to_alarm <= var.alarm_evaluation_periods
    error_message = "alarm_datapoints_to_alarm must be between 1 and alarm_evaluation_periods."
  }
}

variable "alarm_sns_topic_arn" {
  description = "Optional SNS topic for alarm and OK actions. null = no actions (the core reads alarm state changes on its own)."
  type        = string
  default     = null
}

# --- LOAD GENERATOR ------------------------------------------------------------

variable "loadgen_enabled" {
  description = "Turns on the load generator's 1-minute schedule. Keep false except during M2 tests and drills."
  type        = bool
  default     = false
}

variable "loadgen_checkout_per_min" {
  description = "POST /checkout requests the load generator sends per minute. Must be >= checkout_5xx_min_requests for the 5xx alarm to evaluate."
  type        = number
  default     = 20
}

variable "loadgen_catalog_per_min" {
  description = "GET /catalog requests the load generator sends per minute."
  type        = number
  default     = 30
}

variable "loadgen_reserved_concurrency" {
  description = "Reserved concurrency for the load generator. -1 = no reservation (the account limit is too low to reserve; use 1 once it is raised so runs never overlap)."
  type        = number
  default     = -1
}

# --- M8 NIGHTMARE DRILL (drill.tf) ----------------------------------------------

variable "drill_enabled" {
  description = "Deploys the Nightmare Drill (FIS on checkout, drill API, worker, state machine, /drill.json). false = none of it, and infra/demo applies without infra/core."
  type        = bool
  default     = true
}

variable "core_outputs_file" {
  description = "Path to the core outputs (written by infra/core), relative to infra/demo. Read only when drill_enabled."
  type        = string
  default     = "../outputs/core.json"

  validation {
    condition     = !var.drill_enabled || fileexists(var.core_outputs_file)
    error_message = "core outputs file not found (core_outputs_file): apply infra/core first or set drill_enabled = false."
  }
}

variable "drill_safety_concurrency" {
  description = "Safety alarm threshold: account Lambda ConcurrentExecutions (Maximum). Set to ~80% of the account limit (aws lambda get-account-settings)."
  type        = number
  # 80% of the account limit of 1000 (was 8 for the old limit of 10: the slow scenario's 1.5 s
  # delay alone reaches 8 and tripped the safety stop on 2026-12-01).
  default = 800

  validation {
    condition     = var.drill_safety_concurrency >= 1
    error_message = "drill_safety_concurrency must be at least 1."
  }
}

variable "drill_daily_limit" {
  description = "Max drill runs started per UTC day (shared judge account: bounds FIS cost and phone calls)."
  type        = number
  default     = 100

  validation {
    condition     = var.drill_daily_limit >= 0 && floor(var.drill_daily_limit) == var.drill_daily_limit
    error_message = "drill_daily_limit must be a whole number >= 0."
  }
}

variable "fis_slow_poll_seconds" {
  description = "AWS_FIS_SLOW_POLL_INTERVAL_SECONDS on checkout (FIS default 60 s means up to 60 s before a fault starts)."
  type        = number
  default     = 15

  validation {
    condition     = var.fis_slow_poll_seconds >= 1
    error_message = "fis_slow_poll_seconds must be at least 1."
  }
}
