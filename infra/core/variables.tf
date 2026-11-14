variable "project_name" {
  description = "Project name, used as the prefix for resource names."
  type        = string
  default     = "sirenus"
}

variable "env" {
  description = "Environment name, used in the name prefix and the env tag. Agents deploy to dev only; demo deploys only through CI."
  type        = string
  default     = "dev"
}

variable "region" {
  description = "AWS region for this stack's resources. Must match the region of the paged alarms (EventBridge rules are regional) and sits next to Connect."
  type        = string
  default     = "us-east-1"
}

variable "tags" {
  description = "Extra tags for this stack's resources, on top of the project and env tags."
  type        = map(string)
  default     = {}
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

variable "page_alarm_prefix" {
  description = "CloudWatch alarm name prefix that pages. The EventBridge rule matches state changes of alarms with this prefix; the adapter itself never checks it."
  type        = string
  default     = "sirenus-page-"
}

variable "tier1_wait_seconds" {
  description = "Tier 1 wait for an ack before escalating, in seconds. Passed to ingest, which puts it in the execution input."
  type        = number
  default     = 30

  validation {
    condition     = var.tier1_wait_seconds > 0 && floor(var.tier1_wait_seconds) == var.tier1_wait_seconds
    error_message = "tier1_wait_seconds must be a positive whole number."
  }
}

variable "tier2_wait_seconds" {
  description = "Tier 2 wait for an ack before the incident is marked unacknowledged, in seconds. Passed to ingest, which puts it in the execution input."
  type        = number
  default     = 30

  validation {
    condition     = var.tier2_wait_seconds > 0 && floor(var.tier2_wait_seconds) == var.tier2_wait_seconds
    error_message = "tier2_wait_seconds must be a positive whole number."
  }
}
