import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AvailabilityCheckPanel } from "../app/components/forms/AvailabilityCheckPanel";

vi.mock("../app/data/boardMeetingData", () => ({
  useAvailabilityPollRegistry: () => ({ items: [] }),
}));

describe("MT-05 candidate slot date/time integrity", () => {
  it("shows and applies exactly the entered civil date/time, even in a browser DST gap", () => {
    const onValuesChange = vi.fn();
    render(<AvailabilityCheckPanel values={{candidate_slot_1:"2027-03-14T02:30", candidate_slot_2:"2028-02-29T23:45"}} onValuesChange={onValuesChange} />);
    expect(screen.getByText(/Mar 14, 2027.*02:30 AM/i)).toBeInTheDocument();
    expect(screen.getByText(/Feb 29, 2028.*11:45 PM/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name:"Use candidate slot 1"}));
    expect(onValuesChange).toHaveBeenLastCalledWith({meeting_date:"2027-03-14",start_time:"02:30"});
    fireEvent.click(screen.getByRole("button", {name:"Use candidate slot 2"}));
    expect(onValuesChange).toHaveBeenLastCalledWith({meeting_date:"2028-02-29",start_time:"23:45"});
    expect(onValuesChange).toHaveBeenCalledTimes(2);
  });

  it.each(["not a date","2027-02-29T09:00","2027-04-31T10:00","2027-01-01","2027-01-01T24:00","2027-01-01T10:60","2027-01-01T10:00:60","2027-01-01T10:00Z","0000-01-01T12:00"])("does not offer to apply invalid or ambiguous slot %s", (slot) => {
    const onValuesChange = vi.fn();
    render(<AvailabilityCheckPanel values={{candidate_slot_1:slot, meeting_date:"2027-02-10", start_time:"14:00"}} onValuesChange={onValuesChange} />);
    expect(screen.getByText("Invalid slot")).toBeInTheDocument();
    expect(screen.queryByRole("button",{name:/Use candidate slot/})).not.toBeInTheDocument();
    expect(onValuesChange).not.toHaveBeenCalled();
  });

  it("keeps blank slots hidden and never offers mutation in read-only preview", () => {
    const onValuesChange = vi.fn();
    const {rerender} = render(<AvailabilityCheckPanel values={{candidate_slot_1:"",candidate_slot_2:" "}} onValuesChange={onValuesChange}/>);
    expect(screen.queryByText(/Candidate Slots/)).not.toBeInTheDocument();
    rerender(<AvailabilityCheckPanel values={{candidate_slot_1:"2027-01-01T12:00"}} onValuesChange={onValuesChange} disabled/>);
    expect(screen.getByText(/Jan 1, 2027.*12:00 PM/i)).toBeInTheDocument();
    expect(screen.queryByRole("button",{name:/Use candidate slot/})).not.toBeInTheDocument();
    expect(onValuesChange).not.toHaveBeenCalled();
  });
});
