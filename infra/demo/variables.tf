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
  description = "Minimum POST /checkout requests in a period before its 5xx rate counts; below this the rate is treated as 0."
  type        = number
  default     = 10

  validation {
    condition     = var.checkout_5xx_min_requests >= 1
    error_message = "checkout_5xx_min_requests must be at least 1."
  }
}

variable "checkout_latency_p95_threshold_ms" {
  description = "POST /checkout p95 latency (ms) at or above which the alarm fires. Warm baseline: p50 26 ms, p99 145 ms."
  type        = number
  default     = 400

  validation {
    condition     = var.checkout_latency_p95_threshold_ms > 0
    error_message = "checkout_latency_p95_threshold_ms must be positive."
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
