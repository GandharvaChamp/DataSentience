from typing import Literal

from pydantic import BaseModel, Field


class RoleIn(BaseModel):
    role: str


class FacilityIn(BaseModel):
    code: str = Field(min_length=1, max_length=20)
    name: str = Field(min_length=1, max_length=120)
    location: str = ""
    lighting_kw: float = 10
    carbon_kg_per_kwh: float = Field(default=0.4, ge=0, le=2)
    energy_price_usd: float = Field(default=0.12, ge=0, le=5)


class EquipmentIn(BaseModel):
    facility_id: str
    tag: str = Field(min_length=1, max_length=30)
    type: Literal["rack", "server", "crac", "ups", "pdu"]
    name: str = Field(min_length=1, max_length=120)
    depends_on: list[str] = []
    vendor_id: str | None = None
    model: str = ""


class ThresholdIn(BaseModel):
    warning: float
    critical: float


class FaultIn(BaseModel):
    equipment_id: str
    kind: Literal["fan_degradation", "battery_wear", "overheating", "pdu_overload", "humidity_spike"]


class VendorIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    contact_name: str = ""
    email: str = Field(min_length=3, max_length=200)
    phone: str = ""
    services: list[Literal["rack", "server", "crac", "ups", "pdu"]] = []
    sla_hours: int = Field(default=8, ge=1, le=720)


class DecisionIn(BaseModel):
    decision: Literal["approve", "reject"]
    reason: str | None = None


class ResolveIn(BaseModel):
    confirmed: bool
    actual_cause: str | None = None
    note: str = ""


class StatusIn(BaseModel):
    status: Literal["open", "investigating"]


class DraftIn(BaseModel):
    vendor_id: str
    work_order_id: str | None = None
    use_ai: bool = True


class EmailEditIn(BaseModel):
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=8000)


class ReplyIn(BaseModel):
    note: str = Field(min_length=1, max_length=4000)


class WorkOrderIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = ""
    equipment_id: str
    incident_id: str | None = None
    recommendation_id: str | None = None
    kind: Literal["reactive", "preventive"] = "reactive"
    priority: Literal["P1", "P2", "P3"] = "P2"
    assignee_type: Literal["technician", "vendor"]
    assignee_id: str
    scheduled_for: str
    cost_estimate: float = 0
    recurrence_months: int | None = Field(default=None, ge=1, le=60)


class WorkOrderPatch(BaseModel):
    status: Literal["scheduled", "in_progress", "completed", "cancelled"] | None = None
    cost_actual: float | None = None
    note: str | None = None
    scheduled_for: str | None = None


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(max_length=4000)


class AssistantIn(BaseModel):
    message: str = Field(min_length=1, max_length=500)
    history: list[ChatTurn] = Field(default=[], max_length=10)


ReportKind = Literal["incidents", "work_orders", "pue", "energy"]


class ScheduleIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    kinds: list[ReportKind] = Field(min_length=1)
    frequency: Literal["daily", "weekly"] = "weekly"
    weekday: int = Field(default=0, ge=0, le=6)  # 0 = Monday (used when weekly)
    hour: int = Field(default=7, ge=0, le=23)    # UTC
    recipient_ids: list[str] = Field(min_length=1, max_length=50)
    active: bool = True


class OnCallIn(BaseModel):
    user_ids: list[str] = []


class WhatIfIn(BaseModel):
    facility_id: str
    load_pct: float = Field(default=0, ge=-50, le=100)
    airflow_pct: float = Field(default=0, ge=-80, le=50)
    offline_crac_ids: list[str] = []
    ramp_minutes: int = Field(default=60, ge=5, le=1440)
