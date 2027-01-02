terraform {
  required_version = ">= 1.10"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.22"
    }
  }

  backend "s3" {
    key          = "infra/cloudflare/terraform.tfstate"
    region       = "eu-north-1"
    encrypt      = true
    use_lockfile = true
  }
}

variable "import_existing" {
  description = "Disable only when provisioning a new installation."
  type        = bool
  default     = true
}

variable "account_id" {
  type = string
}

variable "backup_bucket" {
  type = string
}

variable "notice_bucket" {
  type = string
}

locals {
  buckets = {
    backups = { name = var.backup_bucket, jurisdiction = "eu" }
    notices = { name = var.notice_bucket, jurisdiction = "default" }
  }
}

import {
  for_each = var.import_existing ? local.buckets : {}
  to       = cloudflare_r2_bucket.storage[each.key]
  id       = "${var.account_id}/${each.value.name}/${each.value.jurisdiction}"
}

resource "cloudflare_r2_bucket" "storage" {
  for_each      = local.buckets
  account_id    = var.account_id
  name          = each.value.name
  jurisdiction  = each.value.jurisdiction
  storage_class = "Standard"

  lifecycle {
    prevent_destroy = true
  }
}
