variable "aws_account_id" {
  type = string
}

variable "account_suffix" {
  description = "Suffix to distinguish AWS accounts"
  type        = string
}

variable "environment" {
  description = "Deployment environment"
  type        = string
  default     = "production"
}

variable "app_origins" {
  description = "Web app origins that upload files straight to the buckets"
  type        = list(string)
}
