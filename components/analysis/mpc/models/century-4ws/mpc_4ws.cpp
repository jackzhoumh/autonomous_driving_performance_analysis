/*
 *    This file is part of ACADO Toolkit.
 *
 *    ACADO Toolkit -- A Toolkit for Automatic Control and Dynamic Optimization.
 *    Copyright (C) 2008-2014 by Boris Houska, Hans Joachim Ferreau,
 *    Milan Vukov, Rien Quirynen, KU Leuven.
 *    Developed within the Optimization in Engineering Center (OPTEC)
 *    under supervision of Moritz Diehl. All rights reserved.
 *
 *    ACADO Toolkit is free software; you can redistribute it and/or
 *    modify it under the terms of the GNU Lesser General Public
 *    License as published by the Free Software Foundation; either
 *    version 3 of the License, or (at your option) any later version.
 *
 *    ACADO Toolkit is distributed in the hope that it will be useful,
 *    but WITHOUT ANY WARRANTY; without even the implied warranty of
 *    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
 *    Lesser General Public License for more details.
 *
 *    You should have received a copy of the GNU Lesser General Public
 *    License along with ACADO Toolkit; if not, write to the Free Software
 *    Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301  USA
 *
 */

 /**
 *    \file   mpc.cpp
 *    \author Jack
 *    \date   2026
 */

#include <acado_code_generation.hpp>

USING_NAMESPACE_ACADO

int main(int argc, char * const argv[ ])
{
	//
	// OCP parameters
	//
	// Sampling time
	double Ts = 0.1;
	// Number of shootin' intervals
	int Np = 30;
	// Number of integrator steps per shootin' interval
	int Ni = 2; // default: 1

	// Constraint
	bool Mode_Test = false;

	//
	// DEFINE THE VARIABLES
	//
	
	// enum DifferentialStateIndex
	// {
	// 	IDX_X = 0,
	// 	IDX_Y,
	// 	IDX_PSI,
	// 	IDX_V,
	// 	IDX_A,
	// 	IDX_DELTA_F,
	// 	IDX_DELTA_R,
	// 	NUM_DIFF_STATES
	// };

	// enum ControlIndex
	// {
	// 	IDX_JERK = 0,
	// 	IDX_OMEGA_F,
	// 	IDX_OMEGA_R,
	// 	NUM_CONTROLS
	// };

	// DifferentialState xd("xd", NUM_DIFF_STATES, 1);
	// Control u("u", NUM_CONTROLS, 1);
	
	DifferentialState	x;			// Global longitudinal position [m]
	DifferentialState	y;			// Global lateral position [m]
	DifferentialState	psi;		// Vehicle yaw angle [rad]
	// AlgebraicState		beta;		// Vehicle sideslip angle determined by the algebraic constraint [rad]
	DifferentialState	v;			// Vehicle speed [m/s]
	DifferentialState	a;			// Longitudinal acceleration [m/s^2]
	DifferentialState	delta_f;	// Front-wheel steering angle [rad]
	DifferentialState	delta_r;	// Rear-wheel steering angle [rad]

	Control				jerk;		// Longitudinal jerk [m/s^3]
	Control				omega_f;	// Rate of the front-wheel steering angle [rad/s]
	Control				omega_r;	// Rate of the rear-wheel steering angle [rad/s]
	
	IntermediateState	beta;		// Sideslip angle calculated by the kinematic model [rad]
	IntermediateState	v_y;		// Vehicle lateral velocity in the body frame [m/s]
	IntermediateState	delta_y;	// Common-mode (average) steering angle [rad]
	IntermediateState	delta_psi;	// Differential steering angle [rad]
	IntermediateState	omega_y;	// Rate of the common-mode steering angle [rad/s]
	IntermediateState	omega_psi;	// Rate of the differential steering angle [rad/s]

	//
	// DEFINE THE MODEL PARAMETERS
	//
	OnlineData lf;		// Distance from the center of gravity to the front axle [m]
	OnlineData lr;		// Distance from the center of gravity to the rear axle [m]
	// OnlineData mf;		//
	// OnlineData mr;		//
	// OnlineData Iz;		//
	// OnlineData Cf;		//
	// OnlineData Cr;		//

	//
	// DEFINE THE MODEL EQUATIONS
	//
	DifferentialEquation f;

	delta_y = 0.5 * (delta_f + delta_r);
	delta_psi = 0.5 * (delta_f - delta_r);
	omega_y = 0.5 * (omega_f + omega_r);
	omega_psi = 0.5 * (omega_f - omega_r);
	beta = atan((lr * tan(delta_f) + lf * tan(delta_r)) / (lf +lr));
	v_y = v * sin(beta);

	f << dot(x) == v * cos(psi + beta);
	f << dot(y) == v * sin(psi + beta);
	f << dot(psi) == (v * cos(beta) / (lf +lr)) * (tan(delta_f) - tan(delta_r));
	f << dot(v) == a;
	f << dot(a) == jerk;
	f << dot(delta_f) == omega_f;
	f << dot(delta_r) == omega_r;

	Expression states;
	// states << x << y << psi << beta << v << a << delta_f << delta_r;
	states << x << y << psi << beta << v << a << delta_f << delta_r << delta_y << delta_psi;
	Expression controls;
	controls << jerk << omega_f << omega_r;

	//
	// OCP PROBLEM FORMULATION
	//
	OCP ocp(0.0, Np * Ts, Np);

	ocp.setModel( f ); // subjectTo

    ocp.subjectTo( -0.30	<= beta			<= 0.30	);
    ocp.subjectTo( -10.0	<= v			<= 10.0	);
    ocp.subjectTo( -1.10	<= v_y			<= 1.10	);
    ocp.subjectTo( -3.0		<= a			<= 3.0	);
    ocp.subjectTo( -0.65	<= delta_f		<= 0.65	);
    ocp.subjectTo( -0.64	<= delta_r		<= 0.64	);
    ocp.subjectTo( -0.61	<= delta_y		<= 0.61	);
    ocp.subjectTo( -0.60	<= delta_psi	<= 0.60	);
    
    ocp.subjectTo( -5.0		<= jerk			<= 5.0	);
    ocp.subjectTo( -1.30	<= omega_f		<= 1.30	);
    ocp.subjectTo( -1.28	<= omega_r		<= 1.28	);
    ocp.subjectTo( -1.22	<= omega_y		<= 1.22	);
    ocp.subjectTo( -1.20	<= omega_psi	<= 1.20	);

	// Measurement function h(x, u) on first N nodes
	Function h;
	h << states << controls;

	// Weighting matrices and measurement functions
	BMatrix W = eye<bool>( h.getDim() );

	Function hN;
	hN << states;

	BMatrix WN = eye<bool>( hN.getDim() );

	ocp.minimizeLSQ(W, h);
	ocp.minimizeLSQEndTerm(WN, hN);

	OCPexport mpc( ocp );

	mpc.set(HESSIAN_APPROXIMATION, GAUSS_NEWTON);
	mpc.set(DISCRETIZATION_TYPE, MULTIPLE_SHOOTING);
	mpc.set(INTEGRATOR_TYPE, INT_RK4); // Use implicit RK methods for AlgebraicState
	mpc.set(DYNAMIC_SENSITIVITY, FORWARD);
	// mpc.set(LINEAR_ALGEBRA_SOLVER, GAUSS_LU);
	mpc.set(NUM_INTEGRATOR_STEPS, Np * Ni);
	mpc.set(MEASUREMENT_GRID, OFFLINE_GRID);
	// mpc.set(IMPLICIT_INTEGRATOR_NUM_ITS, 5);
	mpc.set(SPARSE_QP_SOLUTION, FULL_CONDENSING);
	mpc.set(FIX_INITIAL_STATE, BT_TRUE);
	mpc.set(QP_SOLVER, QP_QPOASES);
	mpc.set(HOTSTART_QP, YES);
	mpc.set(LEVENBERG_MARQUARDT, 0.0);
	mpc.set(GENERATE_TEST_FILE, BT_TRUE);
	mpc.set(GENERATE_MAKE_FILE, BT_TRUE);
	mpc.set(GENERATE_SIMULINK_INTERFACE, BT_FALSE);
	mpc.set(GENERATE_MATLAB_INTERFACE, BT_FALSE);
	mpc.set(USE_SINGLE_PRECISION, BT_FALSE);
	mpc.set(PRINTLEVEL, DEBUG);
	mpc.set(CG_USE_VARIABLE_WEIGHTING_MATRIX, YES);
	mpc.set(CG_HARDCODE_CONSTRAINT_VALUES, NO);
	mpc.set(CG_USE_ARRIVAL_COST, NO);

	const auto makeExportDirectory = [](const char* sourcePath) -> std::string {
		const std::string sourceFile(sourcePath);
		const std::string::size_type separator = sourceFile.find_last_of("/\\");
		const std::string sourceDirectory = separator == std::string::npos
			? "."
			: sourceFile.substr(0, separator);
		std::string fileName = separator == std::string::npos
			? sourceFile
			: sourceFile.substr(separator + 1);

		const std::string::size_type extension = fileName.find_last_of('.');
		if (extension != std::string::npos)
			fileName.erase(extension);

		return sourceDirectory + "/export_" + fileName;
	};

	if (mpc.exportCode(makeExportDirectory(__FILE__)) != SUCCESSFUL_RETURN)
		return EXIT_FAILURE;

	mpc.printDimensionsQP( );

	return EXIT_SUCCESS;
}
