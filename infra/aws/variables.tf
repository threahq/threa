variable "account_suffix" {
  description = "Suffix to distinguish AWS accounts (e.g. friends, prod)"
  type        = string
  default     = "friends"
}

variable "environment" {
  description = "Deployment environment"
  type        = string
  default     = "production"
}

variable "app_origins" {
  description = "Web app origins that upload files straight to the buckets"
  type        = list(string)
  default     = ["https://app.threa.io"]
}
