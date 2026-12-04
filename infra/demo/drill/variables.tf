# Inputs from the infra/demo root (drill.tf). Paths are absolute, so this module never walks ../../..

variable "name_prefix" {
  description = "Resource name prefix (sirenus-demo)."
  type        = string
}

variable "project_name" {
  description = "Project name (sirenus), first segment of the /<project>/<env>/ log group names."
  type        = string
}

variable "env" {
  description = "Environment name (demo)."
  type        = string
}

variable "tags" {
  description = "Extra tags for the drill resources (the provider default tags still apply)."
  type        = map(string)
  default     = {}
}

variable "dist_dir" {
  description = "Absolute path to demo-harness/dist (drill-api.mjs, drill-worker.mjs)."
  type        = string
}

variable "build_dir" {
  description = "Absolute path where the Lambda zips are written (infra/demo/.build, git-ignored)."
  type        = string
}

variable "scenarios_dir" {
  description = "Absolute path to demo-harness/scenarios (*.json). FIS templates are built from these files."
  type        = string
}

variable "asl_file" {
  description = "Absolute path to demo-harness/drill/state-machine.asl.json (placeholder: drill_worker_arn)."
  type        = string
}

variable "core" {
  description = "Decoded infra/outputs/core.json."
  type        = any

  validation {
    condition = var.core != null && alltrue([
      for k in ["user_pool_id", "user_pool_client_id", "web_url", "web_bucket", "ssm_prefix", "region", "call_mode", "table_name", "table_arn"] :
      try(var.core[k], null) != null
    ])
    error_message = "core.json lacks one of user_pool_id, user_pool_client_id, web_url, web_bucket, ssm_prefix, region, call_mode, table_name, table_arn: apply infra/core (M7) first or set drill_enabled = false."
  }
}

variable "log_retention_days" {
  description = "Retention for the drill log groups."
  type        = number
}

variable "workload_boundary_arn" {
  description = "Permissions boundary for the drill roles (null = none)."
  type        = string
  default     = null
}

variable "checkout_function_arn" {
  description = "Checkout Lambda ARN: the only FIS target."
  type        = string
}

variable "page_alarms" {
  description = "Composite page alarms by key (errors, latency). Each scenario names one by its pageAlarm field; its ARN is stored on the run and used by the web to match the incident."
  type = map(object({
    name = string
    arn  = string
    # Metric alarms in the composite's rule; the worker re-arms them when its fault goes on.
    children = optional(list(object({
      name = string
      arn  = string
    })), [])
  }))

  validation {
    condition     = length(var.page_alarms) > 0
    error_message = "page_alarms needs at least one page alarm."
  }
}

variable "loadgen_schedule_name" {
  description = "EventBridge Scheduler schedule that drives the load generator."
  type        = string
}

variable "loadgen_schedule_group" {
  description = "Scheduler group of the load gen schedule."
  type        = string
}

variable "loadgen_scheduler_role_arn" {
  description = "Role the load gen schedule target uses (UpdateSchedule resends it, so the worker needs iam:PassRole)."
  type        = string
}

variable "fault_flag_param_name" {
  description = "SSM name of the checkout fault switch."
  type        = string
}

variable "fault_flag_param_arn" {
  description = "SSM ARN of the checkout fault switch."
  type        = string
}

variable "drill_safety_concurrency" {
  description = "Safety alarm threshold on account ConcurrentExecutions (Maximum)."
  type        = number
}

variable "drill_daily_limit" {
  description = "Max drill runs started per UTC day."
  type        = number
}

variable "fis_slow_poll_seconds" {
  description = "AWS_FIS_SLOW_POLL_INTERVAL_SECONDS on checkout."
  type        = number
}

variable "loadgen_function_arn" {
  description = "Load gen Lambda ARN. drill-worker invokes it once at Begin so traffic starts before the next schedule tick."
  type        = string
}
