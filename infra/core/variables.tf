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

# --- M4 The Operator ---------------------------------------------------------------

variable "call_mode" {
  description = "notify-call mode, passed as CALL_MODE. stub writes call_requested only; real also places the Amazon Connect call."
  type        = string
  default     = "stub"

  validation {
    condition     = contains(["stub", "real"], var.call_mode)
    error_message = "call_mode must be \"stub\" or \"real\"."
  }
}

variable "connect_instance_alias" {
  description = "Alias of the existing Amazon Connect instance (in var.region). Read through a data source, never imported. Set it only in a git-ignored *.tfvars file or TF_VAR_connect_instance_alias, never in a committed file."
  type        = string
  sensitive   = true

  validation {
    condition     = length(trimspace(var.connect_instance_alias)) > 0
    error_message = "connect_instance_alias must not be empty."
  }
}

variable "operator_voice" {
  description = "The Operator's voice: Polly voice id and engine. Rendered into the /operator/voice parameter and, with operator_voice_mode = \"fixed\", into the contact flow."
  type = object({
    id     = string
    engine = string
  })
  default = {
    id     = "Matthew"
    engine = "generative"
  }

  validation {
    condition     = length(trimspace(var.operator_voice.id)) > 0 && length(trimspace(var.operator_voice.engine)) > 0
    error_message = "operator_voice.id and operator_voice.engine must not be empty."
  }
}

variable "operator_voice_mode" {
  description = "Set voice form in the Operator flow: dynamic reads voiceId/voiceEngine contact attributes; fixed renders var.operator_voice at deploy time. Switch to fixed if a real call takes the Set voice error branch."
  type        = string
  default     = "dynamic"

  validation {
    condition     = contains(["dynamic", "fixed"], var.operator_voice_mode)
    error_message = "operator_voice_mode must be \"dynamic\" or \"fixed\"."
  }
}

variable "alarm_email" {
  description = "Optional email for the call_start_failed alarm (SNS topic + email subscription; confirm the email once). null = no action. Set it only in a git-ignored *.tfvars file or TF_VAR_alarm_email."
  type        = string
  default     = null
  sensitive   = true

  validation {
    condition     = var.alarm_email == null || can(regex("^[^@\\s]+@[^@\\s]+$", var.alarm_email))
    error_message = "alarm_email must be null or an email address."
  }
}
