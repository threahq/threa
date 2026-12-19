mock_provider "aws" {}

run "regional_uploads" {
  command = plan
  module {
    source = "./modules/region"
  }
  variables {
    aws_region             = "eu-north-1"
    environment            = "example"
    account_suffix         = "example"
    upload_allowed_origins = ["https://chat.example.com"]
  }
  assert {
    condition     = aws_s3_bucket.uploads.bucket == "threa-uploads-eu-north-1-example" && aws_s3_bucket_public_access_block.uploads.restrict_public_buckets
    error_message = "Keep the regional bucket name and restrict public access."
  }
}
