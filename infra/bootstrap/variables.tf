variable "project_name" {
  description = "Project name, used as the prefix for resource names."
  type        = string
  default     = "sirenus"
}

variable "region" {
  description = "AWS region for this stack's resources."
  type        = string
  default     = "ap-southeast-1"
}

variable "github_repository" {
  description = "The only repo allowed to assume the deploy role, as owner/name. Case-sensitive: must match GitHub's spelling exactly."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "Use the form owner/name, with no wildcards."
  }
}
