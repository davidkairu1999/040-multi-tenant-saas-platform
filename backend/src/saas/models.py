"""Strict request contracts; errors are never serialized with submitted input."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from .db import MAX_REVISION

Role = Literal["owner", "member"]
Status = Literal["todo", "in_progress", "done"]
Revision = Annotated[int, Field(strict=True, ge=1, le=MAX_REVISION)]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)

    @field_validator("*", mode="before")
    @classmethod
    def valid_text(cls, value):
        if isinstance(value, str):
            if "\x00" in value:
                raise ValueError("Invalid text")
            try:
                value.encode("utf-8")
            except UnicodeEncodeError:
                raise ValueError("Invalid text") from None
        return value


class Login(Model):
    username: str = Field(pattern=r"^SYN-[A-Z0-9-]{1,24}$")
    password: SecretStr = Field(min_length=1, max_length=128)


class Guard(Model):
    expected_revision: Revision


class ProjectInput(Model):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(max_length=2000)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class ProjectUpdate(ProjectInput, Guard):
    pass


class Project(ProjectInput):
    id: str
    tenant_id: str
    revision: int
    task_count: int
    created_by: str
    created_at: str
    updated_at: str


class TaskInput(Model):
    title: str = Field(min_length=1, max_length=160)
    description: str = Field(max_length=4000)
    status: Status
    assigned_user_id: str | None

    @field_validator("title", mode="before")
    @classmethod
    def trim_title(cls, value):
        return value.strip() if isinstance(value, str) else value


class TaskUpdate(TaskInput, Guard):
    pass


class Task(TaskInput):
    id: str
    tenant_id: str
    project_id: str
    assigned_user_name: str | None
    revision: int
    created_by: str
    created_at: str
    updated_at: str


class User(Model):
    id: str
    username: str
    display_name: str


class Membership(Model):
    tenant_id: str
    tenant_name: str
    role: Role


class Profile(Model):
    user: User
    memberships: list[Membership]
    expires_at: str


class Tenant(Model):
    id: str
    name: str
    role: Role


class Member(Model):
    user_id: str
    display_name: str
    role: Role


class Health(Model):
    status: Literal["ok"]
    application: Literal["project100-saas"]
    schema_version: Literal[1]
