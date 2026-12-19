terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  backend "s3" {
    key          = "infra/aws/terraform.tfstate"
    region       = "eu-north-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region              = "eu-north-1"
  allowed_account_ids = [var.aws_account_id]
}

module "eu_north_1" {
  source = "./modules/region"

  aws_region             = "eu-north-1"
  account_suffix         = var.account_suffix
  environment            = var.environment
  upload_allowed_origins = var.app_origins
}

resource "aws_iam_user" "backend" {
  name = "threa-backend-${var.environment}"

  tags = {
    Environment = var.environment
    Project     = "threa"
  }
}

resource "aws_iam_user_policy" "backend_s3" {
  name = "threa-s3-access"
  user = aws_iam_user.backend.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "s3:GetObject",
          "s3:PutObject",
          "s3:DeleteObject",
          "s3:AbortMultipartUpload",
          "s3:ListMultipartUploadParts",
        ]
        Resource = "arn:aws:s3:::threa-uploads-*-${var.account_suffix}/*"
      },
      {
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = "arn:aws:s3:::threa-uploads-*-${var.account_suffix}"
      },
    ]
  })
}

resource "aws_iam_role" "mediaconvert" {
  name = "threa-mediaconvert-${var.environment}"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "mediaconvert.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })

  tags = {
    Environment = var.environment
    Project     = "threa"
  }
}

resource "aws_iam_role_policy" "mediaconvert_s3" {
  name = "threa-mediaconvert-s3"
  role = aws_iam_role.mediaconvert.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "s3:GetObject",
        "s3:PutObject",
      ]
      Resource = "arn:aws:s3:::threa-uploads-*-${var.account_suffix}/*"
    }]
  })
}

resource "aws_iam_user_policy" "backend_mediaconvert" {
  name = "threa-mediaconvert-access"
  user = aws_iam_user.backend.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "mediaconvert:CreateJob",
          "mediaconvert:GetJob",
          "mediaconvert:DescribeEndpoints",
        ]
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = "iam:PassRole"
        Resource = aws_iam_role.mediaconvert.arn
      },
    ]
  })
}

resource "aws_iam_access_key" "backend" {
  user = aws_iam_user.backend.name
}
