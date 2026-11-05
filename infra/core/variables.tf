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
  description = "AWS region for this stack's resources."
  type        = string
  default     = "ap-southeast-1"
}

variable "tags" {
  description = "Extra tags for this stack's resources, on top of the project and env tags."
  type        = map(string)
  default     = {}
}
