terraform {
  required_version = ">= 1.10.0" # use_lockfile needs 1.10+
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.49"
    }
  }
  backend "s3" {
    bucket       = "sirenus-tf-state-430118860011-ap-southeast-1-an"
    key          = "bootstrap/terraform.tfstate"
    region       = "ap-southeast-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region
}
